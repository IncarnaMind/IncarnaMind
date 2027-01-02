/**
 * The one Check, the window's side (#4170): every Check button, a Note's, a file's, a Canvas's or a reply's,
 * presses `pressCheck` and stops with `stopItemCheck`. The core decides who checks the item and
 * where its result is kept (`checkItem`); here the window follows what it decided: a Note's run on
 * IncarnaMind's model starts with the Note's questions before a paid run, a run on the User's own
 * AI says how it goes on the button, and with neither the connected AI is asked.
 */
import type {
  CanvasPageText,
  CheckItem,
  CheckItemStart,
  FileCheckMade,
  FileCheckResult,
} from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { stillBeingRead } from "./addedDraft";
import { forgetAsked, heardOwnAiStart, ownAiHydrationWatermark } from "./askedAgent";
import { askFirstAgent } from "./askYourAi";
import { forgetWaitingCheck } from "./checkOnceConnected";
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
import { fileNoneOutcome } from "./itemNoneNotice";
import { currentHashOf, itemKey, recordOutcome, setOutcome, setRunning } from "./itemOutcomes";
import { startCheckAsking } from "./mindCheck";
import { ownAiRefusalOf } from "./ownAiRefusals";
import { heardReplyStart, replyCheckWatermark } from "./replyCheck";
import { useAppStore } from "./store";

export {
  dismissItemOutcome,
  type FileCheckOutcome,
  itemKey,
  useItemChecks,
} from "./itemOutcomes";
export type { CheckItem };

/** The words for a file whose check couldn't be made. */
export function refusalWords(made: Exclude<FileCheckMade, { ok: true }>): string {
  switch (made.reason) {
    case "saved-again":
      return translateNow(`error.check.savedAgain.${made.why}`, { name: made.name });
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
        failedAt: new Date().toISOString(),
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
  startHash?: string,
  since?: number,
): Promise<boolean> {
  switch (start.kind) {
    case "refused":
      if (start.made.reason === "saved-again") {
        const { name, why } = start.made;
        recordOutcome(item, { kind: "saved-again", name, why }, startHash);
        return true;
      }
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
        recordOutcome(item, start.result, startHash);
      return true;
    case "own-ai":
      if (item.kind === "reply") return heardReplyStart(item.turnId, start.start, since);
      if (item.kind !== "note") {
        const refused = ownAiRefusalOf(start.start);
        if (refused) {
          forgetAsked({ kind: "check", mindId: start.targetId });
          recordOutcome(item, refused, startHash);
          return true;
        }
      }
      return heardOwnAiStart(start.targetId, start.start, since);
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
        recordOutcome(
          item,
          start.conversationOnly
            ? { kind: "not-asked", reason: "conversation-only", ...start.conversationOnly }
            : await fileNoneOutcome(item),
          startHash,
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

/** What a press asks for beside what waits: every sentence, or those a Document added or changed since could change. */
export interface AskedFor {
  again: boolean;
  added: boolean;
}

const lastAsked = new Map<string, AskedFor>();

/** What the item's last press in this window asked for, for "Try again" to ask the same. */
export const lastAskedOf = (item: CheckItem): AskedFor | undefined => lastAsked.get(itemKey(item));

/**
 * Checks the item, one press: its claims found and checked, as the core decides. `pairingId`:
 * on that AI of the User's, in the background. `page`: a Canvas's text, for its first check.
 * `again`: every sentence, even those with a result.
 */
export async function pressCheck(
  item: CheckItem,
  pairingId?: string,
  page?: CanvasPageText,
  {
    allDocuments = false,
    again = false,
    added = false,
  }: { allDocuments?: boolean; again?: boolean; added?: boolean } = {},
): Promise<boolean> {
  const key = itemKey(item);
  forgetWaitingCheck();
  lastAsked.set(key, { again, added });
  const startHash = currentHashOf(item);
  let checkedHash = startHash;
  setOutcome(key, null);
  if (item.kind === "note") dismissCheckProblem(item.mindId);
  const runs = item.kind === "file" || item.kind === "canvas";
  if (runs) setRunning(key, true);
  const since = item.kind === "reply" ? replyCheckWatermark() : ownAiHydrationWatermark();
  try {
    const start = await core.checkItem({
      item,
      ...(pairingId !== undefined && { pairingId }),
      ...(page && { page }),
      ...(allDocuments && { allDocuments: true }),
      ...(again && { again: true }),
      ...(added && { added: true }),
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
      (all) => void pressCheck(item, pairingId, page, { allDocuments: all === true, again, added }),
      checkedHash,
      since,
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
  stillBeingRead(useAppStore.getState().documents, documentIds);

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
  const since = item.kind === "reply" ? replyCheckWatermark() : ownAiHydrationWatermark();
  const start = await core.checkItem({ item, pairingId, ...(again && { again: true }) });
  if (start.kind === "refused") {
    await follow(item, start, undefined, startHash, since);
    return true;
  }
  if (start.kind === "own-ai" && (item.kind === "file" || item.kind === "canvas")) {
    const versioned = versionedOf(item, startHash);
    noteItemTarget(versioned, start.targetId);
    if (start.start.kind === "stopped") await readCheckDocNow(versioned, start.targetId);
  }
  return start.kind === "own-ai" && (await follow(item, start, undefined, startHash, since));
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
