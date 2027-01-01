/**
 * What a request typed at a Note's foot changed applies at once (#880, #3627), in the window it was
 * asked in, once its turn ended: each Note's changes in one step of its Undo, with the line over
 * them saying what they came to (`applyArrived`). The conversation's own Undo then follows that
 * step as the User undoes and redoes in the Note. The core applies them in a Note that isn't open
 * in an editor.
 */
import type { Editor } from "@tiptap/core";
import { useCallback, useSyncExternalStore } from "react";
import { create } from "zustand";
import type { AskedChangeApplication, AskedChangeTransition } from "../../core/api";
import {
  type AppliedAsked,
  applyArrived,
  applyArrivedInHistory,
  coreApplicationStatus,
  onAskedApplied,
  releaseCoreChange,
  shareCoreUndo,
  undoCoreChange,
} from "./appliedEdits";
import { type ChangedNote, changeFact } from "./changeFacts";
import { core } from "./core";
import type { FollowedSteps } from "./editor/editorUndo";
import { historyEditor } from "./editor/keptHistories";
import { mindEditor, onMindEditorOpen, whenMindEditor } from "./editor/openEditors";
import { editorDoc } from "./editor/proposalReview";
import { askedOf, clearAskedApplying, liveInEditor, liveInHistory } from "./liveAskedRequests";
import { registerTurnApplier } from "./ownAiTurnApply";
import { useAppStore } from "./store";
import { keptTabCopy, tabCopyNow } from "./tabCopies";
import { answerUndoPlace, type Undoable, UndoRefused, undoSettled, useUndo } from "./undo";

export type AskedOutcome = "applied" | "held" | "undone";

interface AskedChangesState {
  /** By turn, then by Note: whether the changes the User asked for there applied or wait. */
  outcomes: Readonly<Record<string, Readonly<Record<string, AskedOutcome>>>>;
}

export const useAskedChanges = create<AskedChangesState>()(() => ({ outcomes: {} }));

type ApplicationRef = Pick<AskedChangeApplication, "undoId" | "held">;

interface Asked {
  turnId: string;
  mindId: string;
  requests: ReadonlySet<string>;
  requested: readonly string[];
  facts: ChangedNote;
  applied: AppliedAsked | null;
  application: ApplicationRef | null;
}

interface HeadlessChange {
  application: ApplicationRef;
  change: Undoable;
  stop: () => void;
  followerStop: (() => void) | null;
  released: boolean;
}

const asked = new Map<string, Asked>();
const recovering = new Set<string>();
const catchingUp = new Map<string, () => void>();
const deferring = new Set<string>();
const headlessChanges = new Map<string, HeadlessChange>();

const keyOf = (turnId: string, mindId: string) => `${turnId} ${mindId}`;

function setOutcome({ turnId, mindId }: Asked, outcome: AskedOutcome): void {
  useAskedChanges.setState((state) => ({
    outcomes: { ...state.outcomes, [turnId]: { ...state.outcomes[turnId], [mindId]: outcome } },
  }));
}

/** Nothing the turn asked for in the Note is left to apply there. */
function forgetOutcome(turnId: string, mindId: string): void {
  useAskedChanges.setState((state) => {
    const { [mindId]: _gone, ...rest } = state.outcomes[turnId] ?? {};
    return { outcomes: { ...state.outcomes, [turnId]: rest } };
  });
}

async function releaseApplication(application: ApplicationRef): Promise<void> {
  await core.releaseAskedChanges(application.undoId).catch(useAppStore.getState().reportError);
}

function releaseHeadless(each: Asked, current: HeadlessChange): void {
  if (current.released) return;
  current.released = true;
  if (each.applied) releaseCoreChange(each.applied.followed);
  else void releaseApplication(current.application);
}

function forgetHeadless(each: Asked, release: boolean): void {
  const key = keyOf(each.turnId, each.mindId);
  const current = headlessChanges.get(key);
  if (!current) return;
  if (useUndo.getState().running?.change === current.change) {
    void undoSettled().then(() => forgetHeadless(each, release));
    return;
  }
  headlessChanges.delete(key);
  current.stop();
  current.followerStop?.();
  current.followerStop = null;
  useUndo.getState().withdraw(current.change);
  if (release) releaseHeadless(each, current);
}

function failHeadless(
  each: Asked,
  current: HeadlessChange,
  error: unknown,
  step: "undo" | "redo",
): never {
  releaseHeadless(each, current);
  each.application = null;
  setOutcome(each, step === "undo" ? "applied" : "undone");
  void undoSettled().then(() => forgetHeadless(each, false));
  throw error;
}

function headlessFor(each: Asked): HeadlessChange | null {
  const key = keyOf(each.turnId, each.mindId);
  const existing = headlessChanges.get(key);
  if (existing) return existing;
  const application = each.application;
  if (!application || application.held) return null;
  const change: Undoable = {
    said: (t) => changeFact(t, each.facts),
    shownAt: answerUndoPlace(each.turnId),
    undo: async () => {
      cancelCatchUp(key);
      const followed = each.applied?.followed;
      if (followed) {
        try {
          const undone = await followed.undo();
          if (undone === false) {
            return failHeadless(
              each,
              current,
              new UndoRefused((t) => t("edit.undo.changedSince"), null),
              "undo",
            );
          }
        } catch (error) {
          return failHeadless(each, current, error, "undo");
        }
      } else {
        let transition: AskedChangeTransition | null;
        try {
          transition = await core.undoAskedChanges(application.undoId);
        } catch (error) {
          return failHeadless(each, current, error, "undo");
        }
        if (!transition) {
          return failHeadless(
            each,
            current,
            new UndoRefused((t) => t("edit.undo.changedSince"), null),
            "undo",
          );
        }
      }
      each.application = null;
      setOutcome(each, "undone");
    },
    redo: async () => {
      const followed = each.applied?.followed;
      if (followed) {
        try {
          const redone = await followed.redo?.();
          if (redone === false) {
            return failHeadless(
              each,
              current,
              new UndoRefused((t) => t("edit.undo.changedSince"), null),
              "redo",
            );
          }
        } catch (error) {
          return failHeadless(each, current, error, "redo");
        }
        setOutcome(each, "applied");
        return;
      }
      let transition: AskedChangeTransition | null;
      try {
        transition = await core.redoAskedChanges(application.undoId);
      } catch (error) {
        return failHeadless(each, current, error, "redo");
      }
      if (!transition) {
        return failHeadless(
          each,
          current,
          new UndoRefused((t) => t("edit.undo.changedSince"), null),
          "redo",
        );
      }
      each.application = application;
      setOutcome(each, "applied");
      const editor = mindEditor(each.mindId);
      if (editor) {
        void undoSettled()
          .then(async () => {
            if (asked.get(key) !== each || each.applied || !each.application) return;
            await recover(each, editor);
          })
          .catch(useAppStore.getState().reportError);
      }
    },
  };
  const current: HeadlessChange = {
    application,
    change,
    released: false,
    followerStop: null,
    stop: () => undefined,
  };
  current.stop = useUndo.subscribe((state) => {
    if (
      !state.done.includes(change) &&
      !state.undone.includes(change) &&
      state.running?.change !== change
    ) {
      forgetHeadless(each, true);
    }
  });
  headlessChanges.set(key, current);
  useUndo.getState().offer(change);
  return current;
}

const OPEN_WAIT_MS = 10_000;

const refOf = ({ undoId, held }: AskedChangeApplication): ApplicationRef => ({ undoId, held });

const openInPlace = (mindId: string) =>
  useAppStore.getState().changeLayout({
    type: "open",
    item: { kind: "mind", mindId },
    where: { in: "place" },
  });

function cancelCatchUp(key: string): void {
  catchingUp.get(key)?.();
}

function applyCore(
  each: Asked,
  editor: Editor,
  application: AskedChangeApplication,
  afterSteps = false,
): void {
  const key = keyOf(each.turnId, each.mindId);
  const headless = headlessChanges.get(key);
  if (headless && !afterSteps) {
    if (deferring.has(key)) return;
    deferring.add(key);
    void undoSettled()
      .then(() => {
        deferring.delete(key);
        if (
          asked.get(key) === each &&
          !each.applied &&
          each.application?.undoId === application.undoId
        ) {
          applyCore(each, editor, application, true);
        }
      })
      .catch((error: unknown) => {
        deferring.delete(key);
        useAppStore.getState().reportError(error);
      });
    return;
  }
  if (!application.held && coreApplicationStatus(editor, application) === "behind") {
    if (catchingUp.has(key)) return;
    const doc = editorDoc(editor);
    if (!doc) return;
    const stop = () => {
      doc.off("afterTransaction", check);
      editor.off("destroy", stop);
      catchingUp.delete(key);
    };
    const check = () => {
      if (
        asked.get(key) !== each ||
        each.applied ||
        each.application?.undoId !== application.undoId ||
        editor.isDestroyed
      ) {
        stop();
        return;
      }
      if (coreApplicationStatus(editor, application) === "behind") return;
      stop();
      applyArrived(editor, each.mindId, each.requests, each.facts, {
        application,
        retainHeadless: headless !== undefined,
        turn: each.turnId,
      });
      each.application = each.applied ? null : refOf(application);
    };
    catchingUp.set(key, stop);
    doc.on("afterTransaction", check);
    editor.on("destroy", stop);
    return;
  }
  cancelCatchUp(key);
  applyArrived(editor, each.mindId, each.requests, each.facts, {
    application,
    retainHeadless: headless !== undefined,
    turn: each.turnId,
  });
  each.application = each.applied ? null : refOf(application);
}

/**
 * Applies the changes one turn asked for in one Note at once, as one step of its Undo with the
 * applied-edit line over them: in its open editor, or in the core. `factsOf` counts what the line
 * says of the requests that apply; `askedTabId` is the tab it was asked in, while the window knows it.
 */
export async function applyTurn(
  turnId: string,
  row: ChangedNote,
  factsOf: (requests: ReadonlySet<string>) => ChangedNote,
  askedTabId?: string,
): Promise<void> {
  const preferredHistory = askedTabId
    ? (tabCopyNow(askedTabId, row.mindId)?.history ?? null)
    : null;
  const editor = preferredHistory ? historyEditor(preferredHistory) : mindEditor(row.mindId);
  if (!editor) {
    clearAskedApplying(row.mindId, new Set(row.requests));
    const kept = keptTabCopy(row.mindId, askedTabId);
    if (kept) {
      const requests = liveInHistory(kept.doc, row);
      if (requests.size === 0) {
        forgetOutcome(turnId, row.mindId);
        return;
      }
      const facts = factsOf(requests);
      const each: Asked = {
        turnId,
        mindId: row.mindId,
        requests,
        requested: row.requests,
        facts,
        applied: null,
        application: null,
      };
      asked.set(keyOf(turnId, row.mindId), each);
      if (
        applyArrivedInHistory(kept.doc, kept.history, row.mindId, requests, facts, {
          turn: turnId,
        }) === "held"
      ) {
        setOutcome(each, "held");
      }
      // A turn never pulls the focus back from the tab the User moved to (#3839).
      if (!askedTabId) await openInPlace(row.mindId);
      return;
    }
    const application = await core.applyAskedChanges({
      answerId: turnId,
      mindId: row.mindId,
      requests: row.requests,
    });
    if (!application) {
      forgetOutcome(turnId, row.mindId);
      return;
    }
    const requests = new Set(application.requests);
    const each: Asked = {
      turnId,
      mindId: row.mindId,
      requests,
      requested: row.requests,
      facts: factsOf(requests),
      applied: null,
      application: refOf(application),
    };
    asked.set(keyOf(turnId, row.mindId), each);
    setOutcome(each, application.held ? "held" : "applied");
    // A tab the User closed stays closed: the changes wait there, with their Undo (#4319).
    if (askedTabId !== undefined || !(await openInPlace(row.mindId))) return;
    const opened = await whenMindEditor(row.mindId, OPEN_WAIT_MS);
    // Undone on the card while the Note opened, and that Undo's entry gone since with a newer
    // change: nothing is left to hold this apply back (#2302).
    if (each.application?.undoId !== application.undoId) return;
    if (opened && editorDoc(opened)) applyCore(each, opened, application);
    return;
  }
  const doc = editorDoc(editor);
  if (!doc) return;
  clearAskedApplying(row.mindId, new Set([...askedOf(doc, row), ...row.requests]), editor);
  const requests = liveInEditor(editor, doc, row);
  if (requests.size === 0) {
    // Only changes that wait, which the card lists as waiting.
    forgetOutcome(turnId, row.mindId);
    return;
  }
  const facts = factsOf(requests);
  const each: Asked = {
    turnId,
    mindId: row.mindId,
    requests,
    requested: row.requests,
    facts,
    applied: null,
    application: null,
  };
  asked.set(keyOf(turnId, row.mindId), each);
  if (applyArrived(editor, row.mindId, requests, facts, { turn: turnId }) === "held") {
    setOutcome(each, "held");
  }
}

registerTurnApplier(applyTurn);

async function recover(each: Asked, editor: Editor): Promise<void> {
  const key = keyOf(each.turnId, each.mindId);
  if (each.applied || !each.application || recovering.has(key)) return;
  recovering.add(key);
  try {
    // The card's Undo of these changes, still running, decides whether there is anything to apply.
    const headless = headlessChanges.get(key);
    if (headless && useUndo.getState().running?.change === headless.change) await undoSettled();
    if (asked.get(key) !== each || each.applied || !each.application) return;
    const application = await core.applyAskedChanges({
      answerId: each.turnId,
      mindId: each.mindId,
      requests: each.requested,
    });
    if (asked.get(key) !== each || each.applied || !each.application) return;
    if (!application) {
      each.application = null;
      return;
    }
    applyCore(each, editor, application);
  } finally {
    recovering.delete(key);
  }
}

onAskedApplied((mindId, requests, applied) => {
  for (const each of asked.values()) {
    if (each.mindId !== mindId || ![...requests].some((request) => each.requests.has(request)))
      continue;
    const key = keyOf(each.turnId, mindId);
    cancelCatchUp(key);
    each.applied = applied;
    each.application = null;
    const current = headlessChanges.get(key);
    if (current) {
      shareCoreUndo(applied.followed, current.change);
      current.followerStop?.();
      const check = () => {
        const state = applied.followed.state();
        if (
          state === "gone" ||
          (state === "done" && !applied.followed.onTop()) ||
          (state === "undone" && applied.followed.canRedo && !applied.followed.canRedo())
        ) {
          forgetHeadless(each, true);
        }
      };
      current.followerStop = applied.followed.observe(check);
      check();
    }
    setOutcome(each, "applied");
  }
});

onMindEditorOpen((mindId, editor) => {
  void Promise.all(
    [...asked.values()].map(async (each) => {
      if (each.mindId === mindId) await recover(each, editor);
    }),
  ).catch(useAppStore.getState().reportError);
});

export type AskedState = "can-undo" | "changed-since" | "undone" | "closed";

const followedOf = (turnId: string, mindId: string) =>
  asked.get(keyOf(turnId, mindId))?.applied?.followed ?? null;

function stateOf(followed: FollowedSteps | null): AskedState {
  const state = followed?.state() ?? "gone";
  if (state === "gone") return "closed";
  if (state === "undone") return "undone";
  return followed?.onTop() ? "can-undo" : "changed-since";
}

export function useAskedState(turnId: string, mindId: string): AskedState {
  const each = asked.get(keyOf(turnId, mindId));
  const followed = followedOf(turnId, mindId);
  const outcome = useAskedChanges((state) => state.outcomes[turnId]?.[mindId]);
  const subscribe = useCallback(
    (changed: () => void) => followed?.observe(changed) ?? (() => undefined),
    [followed],
  );
  return useSyncExternalStore(subscribe, () => {
    if (outcome === "undone") return "undone";
    if (!followed && each?.application && !each.application.held) return "can-undo";
    return stateOf(followed);
  });
}

export function undoAsked(turnId: string, mindId: string): void {
  const key = keyOf(turnId, mindId);
  const current = headlessChanges.get(key);
  if (current) {
    void useUndo.getState().undo(current.change).catch(useAppStore.getState().reportError);
    return;
  }
  const followed = followedOf(turnId, mindId);
  if (followed?.onTop()) {
    void undoCoreChange(followed);
    return;
  }
  const each = asked.get(key);
  if (!each?.application || each.application.held) return;
  cancelCatchUp(key);
  const created = headlessFor(each);
  if (created)
    void useUndo.getState().undo(created.change).catch(useAppStore.getState().reportError);
}
