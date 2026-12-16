import {
  MIND_CONTENT_FIELD,
  type NoteChangeApplied,
  type NoteTurn,
  type NoteTurnEvent,
  type NoteTurnProblem,
  type NoteTurnRequestPayload,
} from "../../core/api";
import { removesOwnText, requestedRequests, whyItWaits } from "../../shared/askedChanges";
import { pendingProposals } from "../../shared/proposals";
import { markTurnFoldable, unmarkTurnFoldable } from "./appliedTurnFold";
import type { ChangedMind } from "./changedMinds";
import { historyEditor } from "./editor/keptHistories";
import { mindEditor } from "./editor/openEditors";
import { editorDoc } from "./editor/proposalReview";
import { describeError } from "./errors";
import { currentTabOf } from "./layoutSlice";
import type { Words } from "./lineNames";
import { useAppStore } from "./store";
import { keptTabCopy, tabCopyNow } from "./tabCopies";

const sum = (
  changes: readonly NoteChangeApplied[],
  field: "changed" | "added" | "tables" | "tablesRemoved",
) => changes.reduce((total, each) => total + (each[field] ?? 0), 0);

const rowOf = (mindId: string, applied: readonly NoteChangeApplied[]): ChangedMind => ({
  mindId,
  created: false,
  filled: false,
  requests: applied.map((each) => each.request),
  wrote: sum(applied, "added"),
  changed: sum(applied, "changed"),
  tables: sum(applied, "tables"),
  ...(sum(applied, "tablesRemoved") > 0 && { tablesRemoved: true as const }),
  charts: 0,
  chartNotDrawn: null,
  unlinkedSources: 0,
  droppedSources: 0,
  extraCells: 0,
});

/** By turn: the changes of a turn asked here that landed or ended, being applied in this window. */
const applying = new Map<string, Promise<void>>();
/** By turn: proposal request ids already sent to `applyTurn` before or at turn end (#4213). */
const appliedRequestsByTurn = new Map<string, Set<string>>();

/** Whether `request` was already handed to `applyTurn` while its turn was still running. */
export function isRequestAppliedEarly(request: string): boolean {
  for (const done of appliedRequestsByTurn.values()) {
    if (done.has(request)) return true;
  }
  return false;
}

/** Filters out changes already handed to `applyTurn` for `turnId` so later working events do not re-hide them. */
export function unappliedWritingChanges(
  turnId: string,
  applied: readonly NoteChangeApplied[],
): NoteChangeApplied[] {
  const done = appliedRequestsByTurn.get(turnId);
  return applied.filter((each) => !each.own && !done?.has(each.request));
}

/**
 * Once a turn asked here landed or ended, its changes applied in this window: until then the core
 * holds them as waiting, so what reads the Note after the turn, such as its Check, waits for this.
 */
export const turnApplied = (turnId: string): Promise<void> =>
  applying.get(turnId) ?? Promise.resolve();

/**
 * Whether `changes` in `mindId` may apply before the turn ends (#4213): the Note has a local copy
 * with every request's Proposals already present (not deferred by IME), and none of the changes
 * strikes any of the person's own text or triggers a hold (writes that strike the person's text
 * wait for turn end so the whole turn is judged together).
 */
function canApplyEarly(
  mindId: string,
  changes: readonly NoteChangeApplied[],
  askedTabId: string | undefined,
): boolean {
  const preferredHistory = askedTabId ? (tabCopyNow(askedTabId, mindId)?.history ?? null) : null;
  const editor = preferredHistory ? historyEditor(preferredHistory) : mindEditor(mindId);
  const doc = editor ? editorDoc(editor) : (keptTabCopy(mindId, askedTabId)?.doc ?? null);
  if (!doc) return false;
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const present = new Set(pendingProposals(blocks).map((each) => each.request));
  const requests = new Set(changes.map((each) => each.request));
  if ([...requests].some((request) => !present.has(request))) return false;
  const asked = requestedRequests(doc, requests);
  if (asked.size === 0) return false;
  if (removesOwnText(blocks, asked, mindId)) return false;
  return whyItWaits(doc, asked, mindId) === null;
}

/** Applies any not-yet-applied non-own changes for `event` once per request id, chaining onto `turnApplied`. */
export function applyTurnChanges(
  event: NoteTurnEvent,
  askedTabId: string | undefined,
  { early = false }: { early?: boolean } = {},
): void {
  const done = appliedRequestsByTurn.get(event.turnId) ?? new Set<string>();
  const fresh = event.applied.filter((change) => !change.own && !done.has(change.request));
  if (fresh.length === 0) return;
  const byNote = new Map<string, NoteChangeApplied[]>();
  for (const each of fresh) byNote.set(each.mindId, [...(byNote.get(each.mindId) ?? []), each]);
  if (early) {
    for (const [mindId, changes] of [...byNote]) {
      if (!canApplyEarly(mindId, changes, askedTabId)) byNote.delete(mindId);
    }
    if (byNote.size === 0) return;
  }
  for (const changes of byNote.values()) {
    for (const each of changes) done.add(each.request);
  }
  appliedRequestsByTurn.set(event.turnId, done);
  const askedFrom = currentTabOf(useAppStore.getState().layout)?.item ?? null;
  const { turnId } = event;
  markTurnFoldable(turnId);
  const previous = applying.get(turnId) ?? Promise.resolve();
  const applied = previous
    .then(() => import("./askedChanges"))
    .then(async ({ applyTurn }) => {
      const settled = await Promise.allSettled(
        [...byNote].map(([mindId, changes]) => {
          const row = rowOf(mindId, changes);
          return applyTurn(turnId, row, () => row, {
            made: false,
            created: false,
            askedFrom,
            ...(askedTabId && { askedTabId }),
          });
        }),
      );
      for (const each of settled) {
        if (each.status === "rejected") useAppStore.getState().reportError(each.reason);
      }
    })
    .catch(useAppStore.getState().reportError)
    .finally(() => {
      if (applying.get(turnId) === applied) applying.delete(turnId);
    });
  applying.set(turnId, applied);
}

/** Clears per-turn early-apply tracking once the turn has reached a terminal state. */
export function finishTurnApplyTracking(turnId: string): void {
  appliedRequestsByTurn.delete(turnId);
  const inflight = applying.get(turnId);
  if (inflight) void inflight.finally(() => unmarkTurnFoldable(turnId));
  else unmarkTurnFoldable(turnId);
}

/** Patches `endedByTurn` when a turn reaches a non-working terminal state. */
export function patchEndedTurn<E>(
  state: { endedByTurn: Record<string, E> },
  event: NoteTurnEvent,
  changed: number,
): { endedByTurn: Record<string, E> } {
  if (event.state === "working") return state;
  const entry = {
    state: event.state,
    changed,
    ...(event.waiting.some((each) => each.mindId === event.mindId && each.count > 0) && {
      waiting: true as const,
    }),
  } as E;
  return { endedByTurn: { ...state.endedByTurn, [event.turnId]: entry } };
}

/**
 * Reconciles renderer state after `core.discardInNote`: if the turn was promoted to running in
 * core at the instant Discard fired (#4287 + #4313), replays the live event instead of marking it
 * ended so a running turn is never hidden as stopped.
 */
export async function applyDiscardedTurn<
  T extends { held: readonly string[]; turnId?: string | null },
  E extends { state: string; changed: number },
>(
  reader: { noteRunningTurns?: () => Promise<NoteTurnEvent[]> },
  conversationId: string,
  turnId: string,
  onLive: (event: NoteTurnEvent) => void,
  onDiscarded: () => void,
  setState: (
    updater: (state: { byConversation: Record<string, T>; endedByTurn: Record<string, E> }) => {
      byConversation?: Record<string, T>;
      endedByTurn: Record<string, E>;
    },
  ) => void,
  discarded = true,
): Promise<void> {
  const live =
    typeof reader.noteRunningTurns === "function"
      ? (await reader.noteRunningTurns()).find((each) => each.turnId === turnId)
      : undefined;
  if (live) {
    onLive(live);
    return;
  }
  if (!discarded) return;
  onDiscarded();
  setState((state) => patchDiscardedTurn(state, conversationId, turnId));
}

/** Appends a newly held turn to a running conversation when it has not already ended (#4313). */
export function patchHeldTurn<
  T extends { state: string; turnId: string | null; held: readonly string[] },
  E,
>(
  state: { byConversation: Record<string, T>; endedByTurn: Record<string, E> },
  conversationId: string,
  turnId: string,
): { byConversation: Record<string, T> } | null {
  if (state.endedByTurn[turnId]) return null;
  const running = state.byConversation[conversationId];
  if (
    !running ||
    running.state !== "working" ||
    running.turnId === turnId ||
    running.held.includes(turnId)
  ) {
    return null;
  }
  return {
    byConversation: {
      ...state.byConversation,
      [conversationId]: { ...running, held: [...running.held, turnId] },
    },
  };
}

/** Patches `useNoteAsks` when a held/unsent turn is discarded (or restored via Undo). */
export function patchDiscardedTurn<
  T extends { held: readonly string[]; turnId?: string | null },
  E extends { state: string; changed: number },
>(
  state: { byConversation: Record<string, T>; endedByTurn: Record<string, E> },
  conversationId: string,
  turnId: string,
  restored = false,
): { byConversation?: Record<string, T>; endedByTurn: Record<string, E> } {
  if (restored) {
    if (!(turnId in state.endedByTurn)) return state;
    const { [turnId]: _gone, ...endedByTurn } = state.endedByTurn;
    return { endedByTurn };
  }
  const running = state.byConversation[conversationId];
  if (running?.turnId === turnId || turnId in state.endedByTurn) return state;
  return {
    endedByTurn: { ...state.endedByTurn, [turnId]: { state: "stopped", changed: 0 } as E },
    ...(running?.held.includes(turnId) && {
      byConversation: {
        ...state.byConversation,
        [conversationId]: { ...running, held: running.held.filter((id) => id !== turnId) },
      },
    }),
  };
}

/**
 * Turns a failed `restoreDiscardedInNote` error into Undo's own wording and keep policy (#822):
 * size refusals drop the Undo step immediately so Undo is never stuck; transient non-size errors
 * keep the step for at most one retry.
 */
export function restoreRefusalOf(
  error: unknown,
  retried: boolean,
): { reason: Words; keep: boolean } {
  const { message, wording } = describeError(error);
  const key = wording?.key;
  if (
    key === "error.noteAsk.tooMuchForProgram" ||
    key === "error.noteAsk.fixAllTooMuchForProgram"
  ) {
    const agent = String(wording?.values?.agent ?? "");
    return {
      keep: false,
      reason: (t) => t("noteColumn.discarded.tooMuchForProgram", { agent }),
    };
  }
  if (key === "error.noteAsk.tooLong") {
    const raw = wording?.values?.max;
    const max =
      typeof raw === "number" ? new Intl.NumberFormat("en").format(raw) : String(raw ?? "");
    return {
      keep: false,
      reason: (t) => t("noteColumn.discarded.tooLong", { max }),
    };
  }
  return {
    keep: !retried,
    reason: (t) =>
      t("noteColumn.discarded.couldNotBringBack", {
        reason: wording ? t(wording.key, wording.values) : message,
      }),
  };
}

/** Whether an unsent turn's problem renders inline on its own conversation row (#822). */
export const isUnsentRowProblem = (problem: NoteTurnProblem | null | undefined): boolean =>
  problem === "too-much-for-program" || problem === "fix-too-much-for-program";

/** Latest unsent turn with a problem that belongs on the input pill (excludes open-column row problems). */
export function storedPreflightTurnOf(
  turns: readonly NoteTurn[] | null | undefined,
  storedRanAt: number,
  shownOpen: boolean,
): NoteTurn | undefined {
  return turns
    ?.slice(storedRanAt + 1)
    .filter(
      (each) =>
        each.outcome === "unsent" &&
        each.problem !== null &&
        (!shownOpen || !isUnsentRowProblem(each.problem)),
    )
    .at(-1);
}

/** Extracts the structured request payload stored on a turn so Undo restores it (#822). */
export function turnRequestPayload(
  turn: Partial<NoteTurnRequestPayload>,
): NoteTurnRequestPayload | undefined {
  if (!turn.fix && !turn.composed && !turn.fixAsk) return undefined;
  return {
    ...(turn.fix && { fix: turn.fix }),
    ...(turn.composed && { composed: turn.composed }),
    ...(turn.fixAsk && { fixAsk: true }),
  };
}
