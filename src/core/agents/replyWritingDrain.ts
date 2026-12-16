import type { MessageKey, MessageParams } from "../../shared/i18n";
import { AgentRefusedError, StoppedCall, stoppedRunKey } from "./refusals";
import { recordLandedVersion } from "./replyWritingReply";
import {
  type ActiveReplyWriting,
  type InFlightLanding,
  type ReplyWritingLandResult,
  type ReplyWritingTurn,
  recordLandingFailure,
  type TurnReplyWritingState,
} from "./replyWritingTypes";

/** Upper bound on draining pending reply-stream landings when a run ends or a Tool call waits (#4392). */
export const LANDING_DRAIN_MS = 8_000;

/**
 * Core upper bound on reconciling an aborted landing already handed to an open editor (#4392).
 * Sits above Electron's 2 s cancel settle so responsive adapters answer first, while bounding a
 * never-settling editor adapter inside the core.
 */
export const RECONCILE_SETTLE_MS = 3_000;

/** Pending queued-turn completion registered while its reply writing finishes landing (#4392). */
export interface PendingTurnEnd {
  readonly done: Promise<void>;
  forceFinish(): void;
}

/** Tracks an async queued-turn landing so it settles cleanly once or closes on drain timeout (#4392). */
export function trackPendingTurnEnd(
  pending: Set<PendingTurnEnd>,
  work: Promise<void>,
  onSettled: () => void,
  onTimeout: () => void,
): void {
  let settled = false;
  const entry: PendingTurnEnd = {
    done: work.finally(() => {
      pending.delete(entry);
      if (settled) return;
      settled = true;
      onSettled();
    }),
    forceFinish: () => {
      pending.delete(entry);
      if (settled) return;
      settled = true;
      onTimeout();
    },
  };
  pending.add(entry);
}

export function createInFlightLanding<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  trimmed: string,
  endedTurn: boolean,
): InFlightLanding<TTurn> {
  let wakeWaiters: () => void = () => undefined;
  const waitDone = new Promise<void>((resolve) => {
    wakeWaiters = resolve;
  });
  return {
    of: entry.of,
    mindId: entry.mindId,
    callId: entry.callId,
    segment: entry.segment,
    trimmed,
    endedTurn,
    cancel: new AbortController(),
    handedToEditor: false,
    landed: false,
    settled: false,
    reconciled: false,
    timedOut: false,
    promise: Promise.resolve(),
    waitDone,
    wakeWaiters,
  };
}

/** Attaches landing settlement, error recording, and cleanup to an `InFlightLanding` record (#4392). */
export function attachInFlightLanding<TTurn extends ReplyWritingTurn>(opts: {
  record: InFlightLanding<TTurn>;
  entry: ActiveReplyWriting<TTurn>;
  state: TurnReplyWritingState;
  allInFlight: Set<InFlightLanding<TTurn>>;
  landingPromise: Promise<ReplyWritingLandResult | null>;
  clearDraft(): void;
  isStopped(): boolean;
  keepStoppedText(): boolean;
  t(key: MessageKey, params?: MessageParams): string;
  onLandError(error: unknown): void;
}): Promise<void> {
  const { record, entry, state, allInFlight } = opts;
  const landing = opts.landingPromise
    .then((landed) => {
      if (record.reconciled || !landed) return;
      record.landed = true;
      recordLandedVersion(state, entry, landed);
    })
    .catch((error: unknown) => {
      opts.clearDraft();
      if (record.reconciled || record.cancel.signal.aborted) return;
      recordLandingFailure({
        state,
        segment: entry.segment,
        trimmed: record.trimmed,
        endedTurn: record.endedTurn,
        stopped: opts.isStopped(),
        keepStoppedText: opts.keepStoppedText(),
        error,
        t: opts.t,
        onLandError: opts.onLandError,
      });
    })
    .finally(() => {
      record.settled = true;
      if (!record.cancel.signal.aborted) {
        state.inFlight.delete(record.waitDone);
        allInFlight.delete(record);
        record.wakeWaiters();
      }
    });
  record.promise = landing;
  state.inFlight.add(record.waitDone);
  allInFlight.add(record);
  return record.waitDone;
}

/** Races `work` against `limitMs` and `signal` abort, cleaning up timers and listeners. */
async function raceWithDeadline(
  work: Promise<void>,
  signal?: AbortSignal,
  limitMs = LANDING_DRAIN_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs);
        timer.unref?.();
        if (signal) {
          if (signal.aborted) {
            resolve();
            return;
          }
          onAbort = () => resolve();
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Waits for in-flight reply landings and pending queued-turn endings up to `limitMs` (or until
 * `signal` aborts). On timeout/abort, runs `onTimeout` and closes any stuck pending turns (#4392).
 */
export async function drainPendingLandings(
  allInFlight: ReadonlySet<{ readonly waitDone: Promise<void> }>,
  pendingEnds: ReadonlySet<PendingTurnEnd>,
  onTimeout: () => Promise<boolean> | boolean,
  signal?: AbortSignal,
  limitMs = LANDING_DRAIN_MS,
): Promise<boolean> {
  if (allInFlight.size === 0 && pendingEnds.size === 0) return true;
  let settled = false;
  const drain = (async () => {
    while (allInFlight.size > 0 || pendingEnds.size > 0) {
      if (allInFlight.size > 0) await Promise.all([...allInFlight].map((each) => each.waitDone));
      if (pendingEnds.size > 0) await Promise.all([...pendingEnds].map((each) => each.done));
    }
    settled = true;
  })();
  await raceWithDeadline(drain, signal, limitMs);
  if (!settled) {
    const allLanded = await onTimeout();
    if (allLanded) {
      if (pendingEnds.size > 0) await Promise.all([...pendingEnds].map((each) => each.done));
      return true;
    }
    for (const each of [...pendingEnds]) each.forceFinish();
  }
  return settled;
}

export type ClearLandingsMode = "timeout" | "stopped" | "discard";

/**
 * Cancels every unsettled landing and reconciles any landing already handed to an open editor
 * before recording copy text or stopped text. A landing that the editor already applied stays
 * landed (no copy text, no "not placed" notice). Returns true when every landing reconciled as
 * landed.
 */
export async function reconcileAndClearLandings<TTurn extends ReplyWritingTurn>(
  allInFlight: Set<InFlightLanding<TTurn>>,
  reconciling: Set<InFlightLanding<TTurn>>,
  stateOf: (of: TTurn) => TurnReplyWritingState,
  clearDraft: (mindId: string, callId: string) => void,
  resolveMode: () => ClearLandingsMode,
  fallbackNotice: () => string,
  reconcileLimitMs = RECONCILE_SETTLE_MS,
): Promise<boolean> {
  const records = [...new Set([...allInFlight, ...reconciling])];
  if (records.length === 0) return true;
  const handovers: InFlightLanding<TTurn>[] = [];
  for (const record of records) {
    if (!record.settled && !record.cancel.signal.aborted) {
      record.cancel.abort();
    }
    if (record.handedToEditor && !record.settled) {
      reconciling.add(record);
      handovers.push(record);
    }
  }
  try {
    if (handovers.length > 0) {
      await raceWithDeadline(
        Promise.all(handovers.map((record) => record.promise)).then(() => undefined),
        undefined,
        reconcileLimitMs,
      );
      const triggered: InFlightLanding<TTurn>[] = [];
      for (const record of handovers) {
        if (!record.settled && record.onReconcileTimeout) {
          record.onReconcileTimeout();
          triggered.push(record);
        }
      }
      if (triggered.length > 0) {
        await Promise.all(triggered.map((record) => record.promise));
      }
    }
  } finally {
    for (const record of handovers) reconciling.delete(record);
  }
  try {
    const mode = resolveMode();
    for (const record of records) {
      if (record.reconciled) continue;
      record.reconciled = true;
      allInFlight.delete(record);
      const state = stateOf(record.of);
      state.inFlight.delete(record.waitDone);
      if (!record.landed) {
        record.timedOut = true;
        clearDraft(record.mindId, record.callId);
        if (mode === "timeout") {
          const fallback = `${fallbackNotice()}\n\n${record.trimmed}`;
          record.segment.fallback = fallback;
          state.fallbackReplies.push(fallback);
          if (record.endedTurn) state.endedInUnplacedWriting = true;
        } else if (mode === "stopped" && record.trimmed !== "") {
          record.segment.stoppedText = record.trimmed;
        }
      }
      record.wakeWaiters();
    }
  } finally {
    for (const record of records) {
      allInFlight.delete(record);
      stateOf(record.of).inFlight.delete(record.waitDone);
      record.wakeWaiters();
    }
  }
  return records.every((record) => record.landed);
}

/**
 * Bounds a pre-Tool-call wait on pending reply landings to `limitMs` while honouring Stop (#4392).
 * On timeout or Stop, cancels and reconciles held landings (keeping copy text on timeout,
 * already-said text without a notice on Stop, or proceeding normally if an editor hand-over had
 * already applied before cancel arrived).
 */
export async function awaitLandingsBeforeToolCall<TTurn extends ReplyWritingTurn>(opts: {
  allInFlight: Set<InFlightLanding<TTurn>>;
  isStopped(): boolean;
  /** Whether the run stopped because its Note is no longer shared, not by the User's Stop. */
  unshared(): boolean;
  isLost?(): boolean;
  signal?: AbortSignal;
  startActive(): void;
  discardAll(): void;
  reconcileAndClear(resolveMode: () => ClearLandingsMode): Promise<boolean>;
  t(key: MessageKey, params?: MessageParams): string;
  tool?: string;
  limitMs?: number;
}): Promise<void> {
  const stopMode = (): ClearLandingsMode => (opts.isLost?.() ? "discard" : "stopped");
  if (opts.isStopped() || opts.signal?.aborted) {
    opts.discardAll();
    await opts.reconcileAndClear(stopMode);
    throw new StoppedCall(opts.t(stoppedRunKey(opts.unshared())));
  }
  opts.startActive();
  const records = [...opts.allInFlight];
  if (records.length === 0) return;
  let done = false;
  const allDone = Promise.all(records.map((each) => each.waitDone)).then(() => {
    done = true;
  });
  await raceWithDeadline(allDone, opts.signal, opts.limitMs ?? LANDING_DRAIN_MS);
  if (opts.isStopped() || opts.signal?.aborted) {
    await opts.reconcileAndClear(stopMode);
    throw new StoppedCall(opts.t(stoppedRunKey(opts.unshared())));
  }
  if (!done || records.some((each) => each.timedOut)) {
    await opts.reconcileAndClear(() =>
      opts.isStopped() || opts.signal?.aborted ? stopMode() : "timeout",
    );
    if (opts.isStopped() || opts.signal?.aborted) {
      throw new StoppedCall(opts.t(stoppedRunKey(opts.unshared())));
    }
    if (records.some((each) => each.timedOut)) {
      throw new AgentRefusedError(
        "failed",
        opts.tool
          ? opts.t("agents.propose.previousWritingTimedOut", { tool: opts.tool })
          : opts.t("agents.propose.previousWritingTimedOutNoTool"),
      );
    }
  }
}
