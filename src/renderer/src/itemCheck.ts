/**
 * The one Check, the window's side (#4170): every Check button, a Note's, a file's, a Canvas's or a reply's,
 * presses `pressCheck` and stops with `stopItemCheck`. The core decides who checks the item and
 * where its result is kept (`checkItem`); here the window follows what it decided: a Note's run on
 * IncarnaMind's model starts with the Note's questions before a paid run, a run on the User's own
 * AI says how it goes on the button, and with neither the connected AI is asked.
 */
import { create } from "zustand";
import type {
  CanvasPageText,
  CheckItem,
  CheckItemStart,
  FileCheckMade,
  FileCheckResult,
} from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { forgetAsked, heardOwnAiStart } from "./askedAgent";
import { askFirstAgent } from "./askYourAi";
import { dismissCheckProblem, setCheckProblem, stopCheck, withCheckAll } from "./checks";
import { core } from "./core";
import {
  type CheckedItem,
  getItemTarget,
  noteItemTarget,
  readCheckDocNow,
  readWaitingCheckDoc,
} from "./fileCheckStore";
import { translateNow } from "./i18n";
import { startCheckAsking } from "./mindCheck";
import { type OwnAiRefusal, ownAiRefusalOf } from "./ownAiRefusals";
import { heardReplyStart } from "./replyCheck";
import { useAppStore } from "./store";

export type { CheckItem };

/** A file's check that ended with something to say: why it gave nothing, or what it checked. */
export type FileCheckOutcome = Exclude<FileCheckResult, { kind: "cancelled" }> | OwnAiRefusal;

/** How the window names an item's check while its target may not exist yet. */
export const itemKey = (item: CheckItem): string => {
  if (item.kind === "note") return item.mindId;
  if (item.kind === "reply") return `reply:${item.turnId}`;
  if (item.kind === "canvas") return `canvas:${item.canvasId}:${item.version}`;
  return item.contentHash ? `doc:${item.documentId}:${item.contentHash}` : `doc:${item.documentId}`;
};

export const useItemChecks = create<{
  /** The files being checked by IncarnaMind's own model now, by `itemKey`. */
  running: Readonly<Record<string, true>>;
  /** How a file's last check ended, when it says something, by `itemKey`. */
  outcomes: Readonly<Record<string, FileCheckOutcome>>;
  /** The file's contentHash when its outcome was recorded, by `itemKey`. */
  outcomeHashes: Readonly<Record<string, string>>;
}>(() => ({ running: {}, outcomes: {}, outcomeHashes: {} }));

const setRunning = (key: string, on: boolean) =>
  useItemChecks.setState((state) => {
    const running = { ...state.running };
    if (on) running[key] = true;
    else delete running[key];
    return { running };
  });

const currentHashOf = (item: CheckItem): string | undefined => {
  if (item.kind !== "file") return undefined;
  if (item.contentHash) return item.contentHash;
  const { documents } = useAppStore.getState();
  return documents.find((doc) => doc.id === item.documentId)?.contentHash;
};

const setOutcome = (key: string, outcome: FileCheckOutcome | null, hash?: string) =>
  useItemChecks.setState((state) => {
    const outcomes = { ...state.outcomes };
    const outcomeHashes = { ...state.outcomeHashes };
    if (outcome) {
      outcomes[key] = outcome;
      if (hash) outcomeHashes[key] = hash;
      else delete outcomeHashes[key];
    } else {
      delete outcomes[key];
      delete outcomeHashes[key];
    }
    return { outcomes, outcomeHashes };
  });

/** Forgets how an item's last check ended, once its problem is dealt with. */
export const dismissItemOutcome = (item: CheckItem) => setOutcome(itemKey(item), null);

/** The words for a file whose check couldn't be made. */
export function refusalWords(made: Exclude<FileCheckMade, { ok: true }>): string {
  switch (made.reason) {
    case "too-many":
      return translateNow(
        made.kind === "items" ? "verify.refused.tooManyItems" : "verify.refused.tooMany",
        {
          typed: made.typed,
          most: made.most,
        },
      );
    case "range":
      return translateNow("verify.refused.range");
    default:
      return translateNow(`verify.refused.${made.reason}` satisfies MessageKey);
  }
}

/** Records an earlier check Note's non-null app result in `useChecks` so its card shows problems. */
function applyNoteOutcome(
  mindId: string,
  result: FileCheckResult,
  retry: (allDocuments?: boolean) => void,
): void {
  switch (result.kind) {
    case "cancelled":
      return;
    case "checked":
      dismissCheckProblem(mindId);
      return;
    case "nothing":
      setCheckProblem(mindId, { kind: "no-claims" });
      return;
    case "busy":
      setCheckProblem(mindId, { kind: "running" });
      return;
    case "no-folder":
      setCheckProblem(mindId, { kind: "no-documents", folderId: null });
      return;
    case "no-documents":
      setCheckProblem(
        mindId,
        withCheckAll(result, () => retry(true)),
      );
      return;
    case "failed":
      setCheckProblem(mindId, {
        kind: "find-failed",
        error: result.error,
        retry: () => {
          dismissCheckProblem(mindId);
          retry();
        },
      });
      return;
    case "not-ready":
    case "local-mode":
    case "only-cited":
      setCheckProblem(mindId, result);
      return;
    case "not-asked":
      setCheckProblem(
        mindId,
        result.reason === "local-mode"
          ? { kind: "local-mode" }
          : { kind: "no-documents", folderId: null },
      );
      return;
  }
}

/** Follows what the core decided for the item; whether a check is running or asked for now. */
async function follow(
  item: CheckItem,
  start: CheckItemStart,
  retry?: (allDocuments?: boolean) => void,
  startHash?: string | null,
): Promise<boolean> {
  switch (start.kind) {
    case "refused":
      useAppStore.getState().reportError(new Error(refusalWords(start.made)));
      return false;
    case "app":
      if (item.kind === "note") {
        if (start.result === null) {
          await startCheckAsking(item.mindId);
          return true;
        }
        applyNoteOutcome(item.mindId, start.result, retry ?? (() => void pressCheck(item)));
        return true;
      }
      if (start.result && start.result.kind !== "cancelled")
        setOutcome(itemKey(item), start.result, startHash ?? currentHashOf(item));
      return true;
    case "own-ai":
      if (item.kind === "reply") return heardReplyStart(item.turnId, start.start);
      if (item.kind !== "note") {
        const refused = ownAiRefusalOf(start.start);
        if (refused) {
          forgetAsked({ kind: "check", mindId: start.targetId });
          setOutcome(itemKey(item), refused, startHash ?? currentHashOf(item));
          return true;
        }
      }
      return heardOwnAiStart(start.targetId, start.start);
    case "ask": {
      if (item.kind === "reply") return heardReplyStart(item.turnId, null);
      const asked = await askFirstAgent(start.targetId, { kind: "check" });
      if (asked === "none") {
        // The card says why nothing checked it: for a Note, as its own run would, such as an AI
        // of the User's that can't read it; for a file or a Canvas, no model and no AI to ask, or
        // only one that checks in a Note's conversation (#4343).
        if (item.kind === "note") {
          await startCheckAsking(item.mindId);
          return true;
        }
        setOutcome(
          itemKey(item),
          start.conversationOnly
            ? { kind: "not-asked", reason: "conversation-only", ...start.conversationOnly }
            : { kind: "not-asked", reason: "not-ready" },
          startHash ?? currentHashOf(item),
        );
      }
      return asked === "asked";
    }
  }
}

const versionedOf = (item: CheckedItem, hash?: string): CheckedItem =>
  item.kind === "file" && !item.contentHash && hash ? { ...item, contentHash: hash } : item;

/** Reads the target of a check of the item as it is now, once the check has one. */
export function checkTargetOf(item: CheckedItem): () => string | null {
  const versioned = versionedOf(item, currentHashOf(item));
  return () => getItemTarget(versioned);
}

/**
 * Checks the item, one press: its claims found and checked, as the core decides. `pairingId`:
 * on that AI of the User's, in the background. `page`: a Canvas's text, for its first check.
 * `again`: every sentence, even those with a result.
 */
export async function pressCheck(
  item: CheckItem,
  pairingId?: string,
  page?: CanvasPageText,
  { allDocuments = false, again = false }: { allDocuments?: boolean; again?: boolean } = {},
): Promise<boolean> {
  const key = itemKey(item);
  const startHash = currentHashOf(item);
  let checkedHash = startHash;
  setOutcome(key, null);
  if (item.kind === "note") dismissCheckProblem(item.mindId);
  const runs = item.kind === "file" || item.kind === "canvas";
  if (runs) setRunning(key, true);
  try {
    const start = await core.checkItem({
      item,
      ...(pairingId !== undefined && { pairingId }),
      ...(page && { page }),
      ...(allDocuments && { allDocuments: true }),
      ...(again && { again: true }),
    });
    checkedHash = start.contentHash ?? startHash;
    if (runs && start.kind !== "refused") {
      const versioned = versionedOf(item, checkedHash);
      noteItemTarget(versioned, start.targetId);
      if (start.kind === "app" || (start.kind === "own-ai" && start.start.kind === "stopped")) {
        await readCheckDocNow(versioned, start.targetId);
      }
    }
    return await follow(
      item,
      start,
      (all) => void pressCheck(item, pairingId, page, { allDocuments: all === true, again }),
      checkedHash,
    );
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  } finally {
    if (runs) {
      readWaitingCheckDoc(versionedOf(item, checkedHash));
      setRunning(key, false);
    }
  }
}

/** The longest a check waits for the files added with its own, as the core's own checks do (#3906). */
const READ_WAIT_MS = 120_000;

const waits = new Map<string, AbortController>();

const beingRead = (documentIds: ReadonlySet<string>): boolean =>
  useAppStore
    .getState()
    .documents.some(
      ({ id, status }) => documentIds.has(id) && (status === "queued" || status === "extracting"),
    );

/**
 * Settles once the files added with the item are read, the item reading as being checked until
 * then: checked before, its sentences would be "Not found" (#4956). False when it was stopped.
 */
export async function addedFilesRead(
  item: CheckItem,
  documentIds: ReadonlySet<string>,
): Promise<boolean> {
  if (!beingRead(documentIds)) return true;
  const key = itemKey(item);
  waits.get(key)?.abort();
  const stop = new AbortController();
  waits.set(key, stop);
  setRunning(key, true);
  let off = () => {};
  const late = AbortSignal.any([stop.signal, AbortSignal.timeout(READ_WAIT_MS)]);
  await new Promise<void>((resolve) => {
    late.addEventListener("abort", () => resolve(), { once: true });
    off = useAppStore.subscribe(() => {
      if (!beingRead(documentIds)) resolve();
    });
  });
  off();
  if (waits.get(key) === stop) {
    waits.delete(key);
    setRunning(key, false);
  }
  return !stop.signal.aborted;
}

/**
 * Checks the item on that AI of the User's in the background (#3606): true when it started, or
 * when that AI can't run it now and the line says why; false when it can only be asked by its link.
 */
export async function checkInBackground(
  item: CheckItem,
  pairingId: string,
  { again = false }: { again?: boolean } = {},
): Promise<boolean> {
  const startHash = currentHashOf(item);
  const start = await core.checkItem({ item, pairingId, ...(again && { again: true }) });
  if (start.kind === "refused") {
    useAppStore.getState().reportError(new Error(refusalWords(start.made)));
    return true;
  }
  if (start.kind === "own-ai" && (item.kind === "file" || item.kind === "canvas")) {
    const versioned = versionedOf(item, startHash);
    noteItemTarget(versioned, start.targetId);
    if (start.start.kind === "stopped") await readCheckDocNow(versioned, start.targetId);
  }
  return start.kind === "own-ai" && (await follow(item, start, undefined, startHash));
}

/** Stops the item's check, whoever runs it: what is done stays. */
export async function stopItemCheck(item: CheckItem): Promise<void> {
  waits.get(itemKey(item))?.abort();
  if (item.kind === "note") stopCheck(item.mindId);
  try {
    await core.stopItemCheck(item);
    if (item.kind === "file" || item.kind === "canvas") readWaitingCheckDoc(item);
  } catch (error) {
    useAppStore.getState().reportError(error);
  }
}
