/**
 * Bounded-wait job lifecycle for the Pyodide Analysis window (./analysis; #4213).
 *
 * A job sent to the Analysis page may wait before `started` arrives while a spare Worker finishes
 * booting or while extra packages (`scipy`, `statsmodels`, `scikit-learn`, `matplotlib`) load.
 * `ANALYSIS_START_WAIT_MS` (45 s) bounds how long one caller waits for `started`—never killing the
 * window or failing the job. At 45 s the caller receives `"still-starting"` while the job keeps
 * progressing; a follow-up call rejoins the same in-flight job. Only a real failure (crash, worker
 * error, or exceeding `ANALYSIS_STUCK_START_MS`) fails and tears down the window.
 */
import type { Logger } from "../core";
import { type AnalysisResult, endedBefore, noAnalysisOutput } from "../shared/analysis";
import type { AnalysisReply, AnalysisRequest } from "../shared/analysisWindow";
import {
  ANALYSIS_STUCK_START_MS,
  type AnalysisWaitOutcome,
  endForWaitOutcome,
  parseAnalysisWorkerResult,
} from "./analysisStart";

export interface PendingAnalysisJob {
  readonly id: number;
  readonly jobJson: string;
  readonly limitMs: number;
  readonly sentAt: number;
  isStarted(): boolean;
  settledOutcome(): { outcome: AnalysisWaitOutcome; ms: number } | null;
  readonly whenStarted: Promise<void>;
  readonly finished: Promise<{ outcome: AnalysisWaitOutcome; ms: number }>;
  /** Stops an actively executing job when the caller aborts after execution began. */
  abortExecution(): void;
  /** Tracks whether a caller is currently awaiting this job. */
  attach(): () => void;
  /** Clears timers without settling if discarded after completion. */
  dispose(): void;
}

export interface StartPendingJobOptions {
  request: AnalysisRequest;
  limitMs: number;
  stuckStartMs: number;
  memoryCheckMs: number;
  memoryLimitKb: number;
  memoryOf(): number | null;
  gone: Promise<string>;
  registerStart(id: number, onStart: () => void): void;
  unregisterStart(id: number): void;
  registerReply(id: number, onReply: (reply: AnalysisReply) => void): void;
  unregisterReply(id: number): void;
  send(request: AnalysisRequest): void;
  /** Called if the job finishes while no caller is attached (e.g. caller left at 45 s). */
  onBackgroundSettled(result: { outcome: AnalysisWaitOutcome; ms: number }): void;
}

export function startPendingAnalysisJob(options: StartPendingJobOptions): PendingAnalysisJob {
  const { request, limitMs, stuckStartMs } = options;
  const sentAt = performance.now();
  let execStartedAt: number | null = null;
  let started = false;
  let settled: { outcome: AnalysisWaitOutcome; ms: number } | null = null;
  let attached = 0;

  let resolveStarted: () => void = () => {};
  const whenStarted = new Promise<void>((resolve) => {
    resolveStarted = resolve;
  });

  let resolveFinished: (result: { outcome: AnalysisWaitOutcome; ms: number }) => void = () => {};
  const finished = new Promise<{ outcome: AnalysisWaitOutcome; ms: number }>((resolve) => {
    resolveFinished = resolve;
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let memory: ReturnType<typeof setInterval> | undefined;

  const clearHandles = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (memory !== undefined) {
      clearInterval(memory);
      memory = undefined;
    }
    options.unregisterReply(request.id);
    options.unregisterStart(request.id);
  };

  const settle = (outcome: AnalysisWaitOutcome) => {
    if (settled !== null) return;
    clearHandles();
    const ms = execStartedAt === null ? 0 : Math.round(performance.now() - execStartedAt);
    settled = { outcome, ms };
    resolveStarted();
    resolveFinished(settled);
    if (attached === 0) options.onBackgroundSettled(settled);
  };

  timer = setTimeout(() => settle({ kind: "no-start" }), stuckStartMs);

  options.registerStart(request.id, () => {
    if (settled !== null || started) return;
    // Once only, whatever the page sends after.
    options.unregisterStart(request.id);
    started = true;
    execStartedAt = performance.now();
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => settle({ kind: "timed-out" }), limitMs);
    resolveStarted();
  });

  memory = setInterval(() => {
    if ((options.memoryOf() ?? 0) > options.memoryLimitKb) settle({ kind: "memory" });
  }, options.memoryCheckMs);

  options.registerReply(request.id, (reply) => settle({ kind: "reply", reply }));
  void options.gone.then((reason) => settle({ kind: "gone", reason }));
  options.send(request);

  return {
    id: request.id,
    jobJson: request.job,
    limitMs,
    sentAt,
    isStarted: () => started,
    settledOutcome: () => settled,
    whenStarted,
    finished,
    abortExecution() {
      settle({ kind: "stopped" });
    },
    attach() {
      attached += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        attached = Math.max(0, attached - 1);
      };
    },
    dispose() {
      clearHandles();
    },
  };
}

export type AwaitPendingJobResult =
  | { kind: "done"; outcome: AnalysisWaitOutcome; ms: number }
  | { kind: "still-starting" }
  | { kind: "stopped" };

export async function awaitPendingAnalysisJob(
  pending: PendingAnalysisJob,
  options: {
    waitLimitMs: number;
    signal: AbortSignal;
    alreadyWaiting: boolean;
    onPhase?: (phase: "starting" | "running") => void;
    log: Pick<Logger, "info">;
  },
): Promise<AwaitPendingJobResult> {
  const { waitLimitMs, signal, alreadyWaiting, onPhase, log } = options;
  const detach = pending.attach();
  try {
    const initial = pending.settledOutcome();
    if (initial !== null) return { kind: "done", ...initial };
    if (signal.aborted) {
      if (pending.isStarted()) pending.abortExecution();
      return { kind: "stopped" };
    }
    if (!pending.isStarted()) {
      if (waitLimitMs <= 0) {
        log.info("analysis.stillStarting", {
          waitLimitMs: 0,
          elapsedMs: Math.max(0, Math.round(performance.now() - pending.sentAt)),
          phase: "job-start",
        });
        return { kind: "still-starting" };
      }
      const preResult = await new Promise<
        | { kind: "started" }
        | { kind: "done"; outcome: AnalysisWaitOutcome; ms: number }
        | { kind: "still-starting" }
        | { kind: "stopped" }
      >((resolve) => {
        let done = false;
        let slowStart: ReturnType<typeof setTimeout> | undefined;
        let waitTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (
          value:
            | { kind: "started" }
            | { kind: "done"; outcome: AnalysisWaitOutcome; ms: number }
            | { kind: "still-starting" }
            | { kind: "stopped" },
        ) => {
          if (done) return;
          done = true;
          if (slowStart !== undefined) clearTimeout(slowStart);
          if (waitTimer !== undefined) clearTimeout(waitTimer);
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        };
        const onAbort = () => finish({ kind: "stopped" });
        if (alreadyWaiting) {
          onPhase?.("starting");
        } else {
          slowStart = setTimeout(() => {
            if (!done && !pending.isStarted() && pending.settledOutcome() === null) {
              onPhase?.("starting");
            }
          }, 400);
        }
        waitTimer = setTimeout(() => {
          log.info("analysis.stillStarting", {
            waitLimitMs,
            elapsedMs: Math.max(0, Math.round(performance.now() - pending.sentAt)),
            phase: "job-start",
          });
          finish({ kind: "still-starting" });
        }, waitLimitMs);
        signal.addEventListener("abort", onAbort, { once: true });
        void pending.finished.then((res) => finish({ kind: "done", ...res }));
        void pending.whenStarted.then(() => {
          const settledNow = pending.settledOutcome();
          if (settledNow !== null) finish({ kind: "done", ...settledNow });
          else finish({ kind: "started" });
        });
      });
      if (preResult.kind !== "started") return preResult;
    }

    const afterStart = pending.settledOutcome();
    if (afterStart !== null) return { kind: "done", ...afterStart };
    onPhase?.("running");
    const onAbort = () => pending.abortExecution();
    if (signal.aborted) {
      pending.abortExecution();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const res = await pending.finished;
      return { kind: "done", ...res };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } finally {
    detach();
  }
}

export const stillStartingAnalysisResult = (): AnalysisResult =>
  endedBefore({ kind: "unavailable", reason: "starting", detail: "Python is still starting." });

export function resolveAnalysisOutcome(options: {
  outcome: AnalysisWaitOutcome;
  ms: number;
  limitMs: number;
  memoryKb: number | null;
  restartAboveKb: number;
  log: Pick<Logger, "info" | "error">;
}): { result: AnalysisResult; replace: "none" | "close" | "restart" } {
  const { outcome, ms, limitMs, memoryKb, restartAboveKb, log } = options;
  let result: AnalysisResult;
  let replace: "none" | "close" | "restart" = "none";
  if (outcome.kind === "reply") {
    if ("result" in outcome.reply) {
      result = parseAnalysisWorkerResult(outcome.reply.result, ms);
      if (result.end.kind === "out-of-memory" || (memoryKb ?? 0) > restartAboveKb) {
        replace = "restart";
      }
    } else {
      log.error("analysis.failed", { message: outcome.reply.failure });
      result = { end: { kind: "crashed" }, output: noAnalysisOutput(), ms };
      replace = "restart";
    }
  } else {
    result = { ...endedBefore(endForWaitOutcome(outcome, limitMs)), ms };
    if (outcome.kind === "no-start") {
      log.error("analysis.noStart", { limitMs: ANALYSIS_STUCK_START_MS });
      replace = "close";
    } else {
      if (outcome.kind === "gone" && outcome.reason !== "closed") {
        log.error("analysis.windowGone", { reason: outcome.reason });
      }
      if (outcome.kind !== "gone" || outcome.reason !== "closed") replace = "restart";
    }
  }
  log.info("analysis.ran", { ms, end: result.end.kind });
  return { result, replace };
}
