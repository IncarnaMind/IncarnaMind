/**
 * A window's local copy of a Mind's Yjs document, kept in step with the
 * core's: it starts from the core's full state, sends every local change to
 * the core, and applies the changes the core pushes. The editor holds one for
 * the Mind it shows; the assistant's card of changes (#202) holds one for each
 * Mind it accepts or rejects changes in.
 *
 * A Mind the core opens read-only (a newer version wrote it) is only a copy to
 * look at: nothing is ever sent from it.
 */
import * as Y from "yjs";
import type { EditCause, MindAccess } from "../../core/api";
import { agentOwnChangeRequestId } from "../../shared/agentOwnChanges";
import { core } from "./core";
import { logCaught } from "./errorLog";
import { describeError } from "./errors";
import { applyKeepingTyping } from "./keptTyping";
import { createMindSaveRetry, hasBehindCopy } from "./mindSaveRetry";

/** Marks changes that came from the core, so they aren't sent back to it. */
export const FROM_CORE = Symbol("from the core");

/** The core's changes from an edit asked for here (#880): not sent back, but this window's Undo takes them back. */
export const EDIT_FROM_CORE = Symbol("an edit asked for here, from the core");

interface Taker {
  doc: Y.Doc;
  take(update: Uint8Array, cause: EditCause): void;
}

/** Each copy that asked to take an edit's updates, by the edit's request. */
const takers = new Map<string, Set<Taker>>();

interface SentUpdate {
  promise: Promise<boolean>;
}

/** The changes this window sent for each Mind that the core does not have yet. */
const sent = new Map<string, Set<SentUpdate>>();

/** What sends a change of each copy the User can edit to the core. */
const senders = new WeakMap<Y.Doc, (update: Uint8Array) => void>();

const grouped = new WeakMap<Y.Doc, Uint8Array[]>();

// Undo needs separate transactions to set a Proposal aside and write the accepted text.
// A quit between two saves must never leave the Note with only the removal (#4230).
export function asOneMindUpdate<T>(doc: Y.Doc, origins: readonly object[], edit: () => T): T {
  const send = senders.get(doc);
  if (!send || grouped.has(doc)) return edit();
  const updates: Uint8Array[] = [];
  const rollback = new Y.UndoManager(doc, {
    trackedOrigins: new Set(origins),
    captureTimeout: Number.MAX_SAFE_INTEGER,
  });
  grouped.set(doc, updates);
  try {
    return edit();
  } catch (error) {
    // Keep the rollback in the same update. Later typing can depend on both transactions.
    while (rollback.undoStack.length > 0) rollback.undo();
    throw error;
  } finally {
    rollback.destroy();
    grouped.delete(doc);
    if (updates.length > 0) send(Y.mergeUpdates(updates));
  }
}

/** Applies a program's write on its own Note to `doc`, keeping the User's typing it removed (#4632). */
export function applyOwnWrite(doc: Y.Doc, update: Uint8Array, origin: symbol): void {
  const send = senders.get(doc);
  if (!send) {
    Y.applyUpdate(doc, update, origin);
    return;
  }
  const kept = applyKeepingTyping(doc, update, origin);
  if (kept) send(kept);
}

/**
 * Prevents incoming core updates from mutating a Mind's Yjs document while an open editor for it
 * is mid-IME composition (`view.composing`), draining queued updates once composition ends (#3839).
 */
export interface ComposingGate {
  isComposing(mindId: string): boolean;
  onceNotComposing(mindId: string, run: () => void): () => void;
  /** Flushes pending DOM keystrokes into ProseMirror/Yjs before a remote update lands (#3839). */
  beforeApply?(mindId: string): void;
}

let composingGate: ComposingGate | null = null;

export function setComposingGate(gate: ComposingGate | null): void {
  composingGate = gate;
}

/**
 * Waits until every change this window sent for the Mind has reached the
 * core, for an ask that must see them: a column move, which copies each cell
 * as it is then, the words just typed into one included. Returns false if any
 * flushed save failed without recovering.
 */
export async function flushMindUpdates(mindId: string): Promise<boolean> {
  let ok = true;
  const seen = new Set<SentUpdate>();
  for (;;) {
    const waiting = sent.get(mindId);
    const pending = waiting ? [...waiting].filter((each) => !seen.has(each)) : [];
    if (pending.length === 0) return ok && !hasBehindCopy(mindId);
    for (const each of pending) seen.add(each);
    const results = await Promise.all(pending.map((each) => each.promise));
    if (results.some((each) => !each)) ok = false;
  }
}

/**
 * Hands the updates of this edit to `take`, in the copy `doc` only: another copy takes them
 * through its own. Returns what stops it.
 */
export function takeEditUpdates(
  requestId: string,
  doc: Y.Doc,
  take: (update: Uint8Array, cause: EditCause) => void,
): () => void {
  const taker = { doc, take };
  const all = takers.get(requestId) ?? new Set<Taker>();
  all.add(taker);
  takers.set(requestId, all);
  return () => {
    all.delete(taker);
    if (all.size === 0 && takers.get(requestId) === all) takers.delete(requestId);
  };
}

export interface OpenedCopy {
  access: MindAccess;
  /** Null when the Mind can't be shown ("update-required"). */
  doc: Y.Doc | null;
}

export interface OpenMindCopyOptions {
  /** Called once a failed save later lands, so any shown save problem can clear. */
  onRecovered?(): void;
}

/**
 * Opens a copy of the Mind: `opened` hears it once its state has arrived,
 * `failed` why it couldn't be opened. Returns what closes it.
 */
export function openMindCopy(
  mindId: string,
  opened: (copy: OpenedCopy) => void,
  failed: (error: unknown) => void,
  options?: OpenMindCopyOptions,
): () => void {
  const local = new Y.Doc();
  let active = true;
  let closed = false;
  let editable = false;
  const deferred: { update: Uint8Array; cause?: EditCause }[] = [];
  let stopWaitingComposition: (() => void) | null = null;
  let flushing = false;
  const applyOne = (update: Uint8Array, cause?: EditCause) => {
    const taker =
      cause && [...(takers.get(cause.requestId) ?? [])].find((each) => each.doc === local);
    if (cause && taker) taker.take(update, cause);
    else if (cause?.requestId === agentOwnChangeRequestId(mindId))
      applyOwnWrite(local, update, FROM_CORE);
    else Y.applyUpdate(local, update, FROM_CORE);
  };
  const flushBeforeApply = () => {
    if (flushing) return;
    const before = composingGate?.beforeApply;
    if (!before) return;
    flushing = true;
    try {
      before(mindId);
    } catch (error: unknown) {
      console.warn(`Could not flush pending editor input for Mind ${mindId}.`, error);
    } finally {
      flushing = false;
    }
  };
  const drainDeferred = () => {
    stopWaitingComposition = null;
    while (active && deferred.length > 0) {
      if (composingGate?.isComposing(mindId)) {
        stopWaitingComposition = composingGate.onceNotComposing(mindId, drainDeferred);
        return;
      }
      flushBeforeApply();
      if (!active || deferred.length === 0) return;
      if (composingGate?.isComposing(mindId)) {
        stopWaitingComposition = composingGate.onceNotComposing(mindId, drainDeferred);
        return;
      }
      const queued = deferred.splice(0);
      for (const item of queued) {
        if (!active) return;
        applyOne(item.update, item.cause);
      }
    }
  };
  // Listen before opening, so nothing pushed in between is missed. Yjs merges in any order.
  const stopListening = core.on("mind.update", ({ mindId: changed, update, cause }) => {
    if (changed !== mindId || !active) return;
    if (flushing || deferred.length > 0 || composingGate?.isComposing(mindId)) {
      deferred.push({ update, cause });
      if (!stopWaitingComposition && composingGate && !flushing) {
        stopWaitingComposition = composingGate.onceNotComposing(mindId, drainDeferred);
      }
      return;
    }
    flushBeforeApply();
    if (!active) return;
    if (composingGate?.isComposing(mindId)) {
      deferred.unshift({ update, cause });
      if (!stopWaitingComposition) {
        stopWaitingComposition = composingGate.onceNotComposing(mindId, drainDeferred);
      }
      return;
    }
    applyOne(update, cause);
    if (active && deferred.length > 0) drainDeferred();
  });
  const trackSend = (promise: Promise<boolean>): Promise<boolean> => {
    const entry: SentUpdate = { promise };
    const waiting = sent.get(mindId) ?? new Set<SentUpdate>();
    waiting.add(entry);
    sent.set(mindId, waiting);
    void promise.finally(() => {
      waiting.delete(entry);
      if (waiting.size === 0 && sent.get(mindId) === waiting) sent.delete(mindId);
    });
    return promise;
  };
  const retry = createMindSaveRetry(mindId, {
    canRetry: () => active && editable,
    retry: () => void store(Y.encodeStateAsUpdate(local), false, true),
    failed,
    onRecovered: options?.onRecovered,
  });
  // A change that built on one the core never got goes again inside the whole copy (#1119);
  // after any failed send the copy stays behind and resends whole until one lands.
  const store = (update: Uint8Array, again: boolean, fromRetry = false): Promise<boolean> => {
    retry.clearTimer();
    const attempt = retry.beginSend();
    const payload = attempt.full ? Y.encodeStateAsUpdate(local) : update;
    return trackSend(
      core.applyMindUpdate(mindId, payload).then(
        () => {
          retry.onLanded(attempt);
          return true;
        },
        (error: unknown) => {
          const missed = describeError(error).wording?.key === "error.mind.missedChange";
          if (missed && again && active)
            return store(Y.encodeStateAsUpdate(local), false, fromRetry);
          retry.onFailed(error, fromRetry);
          return false;
        },
      ),
    );
  };
  const send = (update: Uint8Array, origin: unknown) => {
    if (origin === FROM_CORE || origin === EDIT_FROM_CORE || !editable) return;
    const updates = grouped.get(local);
    if (updates) updates.push(update);
    else void store(update, true);
  };
  let sending = false;
  core.openMind(mindId).then(
    ({ state, access }) => {
      if (!active) return;
      if (access === "update-required") {
        opened({ access, doc: null });
        return;
      }
      editable = access === "edit";
      // Listen only after the initial state loads: an update listener makes Yjs re-encode the
      // whole state just to discard FROM_CORE (#3943).
      Y.applyUpdate(local, state, FROM_CORE);
      if (editable) {
        local.on("update", send);
        senders.set(local, (update) => void store(update, true));
        sending = true;
      }
      opened({ access, doc: local });
    },
    (error: unknown) => {
      if (active) failed(error);
    },
  );
  return () => {
    if (closed) return;
    closed = true;
    active = false;
    stopWaitingComposition?.();
    stopWaitingComposition = null;
    deferred.length = 0;
    stopListening();
    if (sending) local.off("update", send);
    senders.delete(local);
    const shouldFlush = retry.isBehind && editable;
    retry.dispose();
    const closeCore = () => {
      core.closeMind(mindId).catch((error: unknown) => {
        logCaught(error);
      });
    };
    if (shouldFlush) {
      void trackSend(
        core
          .applyMindUpdate(mindId, Y.encodeStateAsUpdate(local))
          .then(
            () => {
              options?.onRecovered?.();
              return true;
            },
            (error: unknown) => {
              retry.onCloseFailed(error);
              return false;
            },
          )
          .finally(closeCore),
      );
    } else {
      closeCore();
    }
  };
}
