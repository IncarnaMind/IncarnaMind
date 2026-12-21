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
import type { AnalysisReply, AnalysisRequest } from "../shared/analysisWindow";
import {
  type AwaitPendingJobResult,
  awaitTaskWithAbort,
  earlyPendingResult,
  resolveAnalysisOutcome,
  stillStartingAnalysisResult,
} from "./analysisJobOutcome";
import { ANALYSIS_STUCK_START_MS, type AnalysisWaitOutcome } from "./analysisStart";

export {
  type AwaitPendingJobResult,
  awaitTaskWithAbort,
  earlyPendingResult,
  resolveAnalysisOutcome,
  stillStartingAnalysisResult,
};

export interface PendingAnalysisJob {
  readonly id: number;
  readonly jobJson: string;
  readonly limitMs: number;
  readonly sentAt: number;
  isStarted(): boolean;
  settledOutcome(): { outcome: AnalysisWaitOutcome; ms: number } | null;
  readonly whenStarted: Promise<void>;
  readonly finished: Promise<{ outcome: AnalysisWaitOutcome; ms: number }>;
  /** Stops this job (only called once every interested caller has stopped). */
  abortExecution(): void;
  /**
   * Registers a caller's signal as interested in this job's result. Persists across 45 s
   * "still starting" returns so a later Stop still reaches the queued job, while a shared job
   * keeps running until every interested caller has stopped (#4213).
   */
  addInterest(signal: AbortSignal): void;
  /** Tracks whether a caller is currently awaiting this job. */
  attach(): () => void;
  /** Clears timers, IPC hooks, and caller interest listeners when discarded. */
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
  /** Called once every caller interested in this job has aborted its signal. */
  onAllAbandoned(): void;
}

export function startPendingAnalysisJob(options: StartPendingJobOptions): PendingAnalysisJob {
  const { request, limitMs, stuckStartMs } = options;
  const sentAt = performance.now();
  let execStartedAt: number | null = null;
  let started = false;
  let settled: { outcome: AnalysisWaitOutcome; ms: number } | null = null;
  let attached = 0;
  let disposed = false;
  const interests = new Map<AbortSignal, () => void>();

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

  const clearInterests = () => {
    for (const [sig, listener] of interests) sig.removeEventListener("abort", listener);
    interests.clear();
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
    addInterest(signal) {
      if (disposed || signal.aborted || interests.has(signal)) return;
      const onAbort = () => {
        interests.delete(signal);
        if (interests.size === 0 && !disposed) options.onAllAbandoned();
      };
      interests.set(signal, onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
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
      disposed = true;
      clearHandles();
      clearInterests();
    },
  };
}

export async function awaitPendingAnalysisJob(
  pending: PendingAnalysisJob,
  options: {
    waitLimitMs: number;
    overallLimitMs?: number;
    signal: AbortSignal;
    alreadyWaiting: boolean;
    /** True when awaiting our own (or shared) job; false when waiting behind a different job. */
    isOwner: boolean;
    onPhase?: (phase: "starting" | "running") => void;
    log: Pick<Logger, "info">;
  },
): Promise<AwaitPendingJobResult> {
  const { waitLimitMs, signal, alreadyWaiting, isOwner, onPhase, log } = options;
  const overallLimitMs = options.overallLimitMs ?? ANALYSIS_STUCK_START_MS;
  const detach = pending.attach();
  try {
    const initial = pending.settledOutcome();
    if (initial !== null) return { kind: "done", ...initial, startWaitMs: 0 };
    if (signal.aborted) return { kind: "stopped" };

    // "still starting" only bounds waiting while the job has not started yet; once running, a
    // waiter behind another caller's job waits up to `overallLimitMs` without aborting it (#4213).
    let startWaitMs = 0;
    if (!pending.isStarted()) {
      if (overallLimitMs <= 0) return { kind: "wait-timed-out" };
      if (waitLimitMs <= 0) {
        log.info("analysis.stillStarting", {
          waitLimitMs: 0,
          elapsedMs: Math.max(0, Math.round(performance.now() - pending.sentAt)),
          phase: "job-start",
        });
        return { kind: "still-starting" };
      }
      const preStartedAt = performance.now();
      const boundMs = Math.min(waitLimitMs, overallLimitMs);
      const hitOverall = overallLimitMs < waitLimitMs;
      const preResult = await new Promise<
        | { kind: "started" }
        | { kind: "done"; outcome: AnalysisWaitOutcome; ms: number }
        | { kind: "still-starting" }
        | { kind: "wait-timed-out" }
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
            | { kind: "wait-timed-out" }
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
          if (hitOverall) {
            finish({ kind: "wait-timed-out" });
            return;
          }
          log.info("analysis.stillStarting", {
            waitLimitMs,
            elapsedMs: Math.max(0, Math.round(performance.now() - pending.sentAt)),
            phase: "job-start",
          });
          finish({ kind: "still-starting" });
        }, boundMs);
        signal.addEventListener("abort", onAbort, { once: true });
        void pending.finished.then((res) => finish({ kind: "done", ...res }));
        void pending.whenStarted.then(() => {
          const settledNow = pending.settledOutcome();
          if (settledNow !== null) finish({ kind: "done", ...settledNow });
          else finish({ kind: "started" });
        });
      });
      startWaitMs = Math.max(0, performance.now() - preStartedAt);
      if (preResult.kind === "done") return { ...preResult, startWaitMs };
      if (preResult.kind !== "started") return preResult;
    }

    const afterStart = pending.settledOutcome();
    if (afterStart !== null) return { kind: "done", ...afterStart, startWaitMs };
    if (signal.aborted) return { kind: "stopped" };
    if (isOwner) onPhase?.("running");
    const runWaitMs = isOwner ? undefined : Math.max(0, overallLimitMs - Math.round(startWaitMs));
    const waited = await awaitTaskWithAbort(pending.finished, signal, runWaitMs);
    return waited.kind === "done" ? { kind: "done", ...waited.value, startWaitMs } : waited;
  } finally {
    detach();
  }
}
