import type { MessageKey, MessageParams } from "../../shared/i18n";
import { AgentRefusedError, StoppedCall } from "./refusals";
import type {
  ActiveReplyWriting,
  InFlightLanding,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";

/** Upper bound on draining pending reply-stream landings when a run ends or a Tool call waits (#4392). */
export const LANDING_DRAIN_MS = 8_000;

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
    timedOut: false,
    promise: Promise.resolve(),
    waitDone,
    wakeWaiters,
  };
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
  allInFlight: ReadonlySet<{ readonly promise: Promise<void> }>,
  pendingEnds: ReadonlySet<PendingTurnEnd>,
  onTimeout: () => void,
  signal?: AbortSignal,
  limitMs = LANDING_DRAIN_MS,
): Promise<boolean> {
  if (allInFlight.size === 0 && pendingEnds.size === 0) return true;
  let settled = false;
  const drain = (async () => {
    while (allInFlight.size > 0 || pendingEnds.size > 0) {
      if (allInFlight.size > 0) await Promise.all([...allInFlight].map((each) => each.promise));
      if (pendingEnds.size > 0) await Promise.all([...pendingEnds].map((each) => each.done));
    }
    settled = true;
  })();
  await raceWithDeadline(drain, signal, limitMs);
  if (!settled) {
    onTimeout();
    for (const each of [...pendingEnds]) each.forceFinish();
  }
  return settled;
}

export type ClearLandingsMode = "timeout" | "stopped" | "discard";

export function keepTimedOutLandings<TTurn extends ReplyWritingTurn>(
  allInFlight: Set<InFlightLanding<TTurn>>,
  stateOf: (of: TTurn) => TurnReplyWritingState,
  clearDraft: (mindId: string, callId: string) => void,
  mode: ClearLandingsMode,
  fallbackNotice: string,
): void {
  for (const record of [...allInFlight]) {
    record.timedOut = true;
    allInFlight.delete(record);
    const state = stateOf(record.of);
    state.inFlight.delete(record.promise);
    clearDraft(record.mindId, record.callId);
    if (mode === "timeout") {
      const fallback = `${fallbackNotice}\n\n${record.trimmed}`;
      record.segment.fallback = fallback;
      state.fallbackReplies.push(fallback);
      if (record.endedTurn) state.endedInUnplacedWriting = true;
    } else if (mode === "stopped" && record.trimmed !== "") {
      record.segment.stoppedText = record.trimmed;
    }
    record.wakeWaiters();
  }
}

/**
 * Bounds a pre-Tool-call wait on pending reply landings to `limitMs` while honouring Stop (#4392).
 * On timeout or Stop, clears the held landings (keeping copy text on timeout, already-said text
 * without a notice on Stop) and throws a plain refusal so the incoming Tool call does not execute.
 */
export async function awaitLandingsBeforeToolCall<TTurn extends ReplyWritingTurn>(opts: {
  allInFlight: Set<InFlightLanding<TTurn>>;
  isStopped(): boolean;
  isLost?(): boolean;
  signal?: AbortSignal;
  startActive(): void;
  discardAll(): void;
  clearAs(mode: ClearLandingsMode): void;
  t(key: MessageKey, params?: MessageParams): string;
  tool?: string;
  limitMs?: number;
}): Promise<void> {
  const stopMode = (): ClearLandingsMode => (opts.isLost?.() ? "discard" : "stopped");
  if (opts.isStopped() || opts.signal?.aborted) {
    opts.discardAll();
    opts.clearAs(stopMode());
    throw new StoppedCall(opts.t("agents.problem.stopped"));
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
    opts.clearAs(stopMode());
    throw new StoppedCall(opts.t("agents.problem.stopped"));
  }
  if (!done || records.some((each) => each.timedOut)) {
    opts.clearAs(opts.isStopped() ? stopMode() : "timeout");
    throw new AgentRefusedError(
      "failed",
      opts.tool
        ? opts.t("agents.propose.previousWritingTimedOut", { tool: opts.tool })
        : opts.t("agents.propose.previousWritingTimedOutNoTool"),
    );
  }
}
