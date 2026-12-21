/**
 * Outcome resolution and abortable task waits for the Pyodide Analysis window (./analysis; #4213).
 */
import type { Logger } from "../core";
import { type AnalysisResult, endedBefore, noAnalysisOutput } from "../shared/analysis";
import {
  ANALYSIS_STUCK_START_MS,
  type AnalysisAcquireResult,
  type AnalysisWaitOutcome,
  acquireFailureEnd,
  endForWaitOutcome,
  parseAnalysisWorkerResult,
} from "./analysisStart";

export type AwaitTaskResult<T> =
  | { kind: "done"; value: T }
  | { kind: "wait-timed-out" }
  | { kind: "stopped" };

export type AwaitPendingJobResult =
  | { kind: "done"; outcome: AnalysisWaitOutcome; ms: number; startWaitMs: number }
  | { kind: "still-starting" }
  | { kind: "wait-timed-out" }
  | { kind: "stopped" };

/** Races `task` against `signal` (and an optional overall wait limit) without cancelling `task` (#4213). */
export async function awaitTaskWithAbort<T>(
  task: Promise<T>,
  signal: AbortSignal,
  limitMs?: number,
): Promise<AwaitTaskResult<T>> {
  if (signal.aborted) return { kind: "stopped" };
  if (limitMs !== undefined && limitMs <= 0) return { kind: "wait-timed-out" };
  return new Promise<AwaitTaskResult<T>>((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (cb: () => void) => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      cb();
    };
    const onAbort = () => finish(() => resolve({ kind: "stopped" }));
    if (limitMs !== undefined) {
      timer = setTimeout(() => finish(() => resolve({ kind: "wait-timed-out" })), limitMs);
    }
    signal.addEventListener("abort", onAbort, { once: true });
    void task.then(
      (value) => finish(() => resolve({ kind: "done", value })),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

export const ANALYSIS_STORAGE_CLEAN_LIMIT_MS = 45_000;

export const stillStartingAnalysisResult = (): AnalysisResult =>
  endedBefore({ kind: "unavailable", reason: "starting", detail: "Python is still starting." });

export const busyAnalysisResult = (): AnalysisResult =>
  endedBefore({
    kind: "unavailable",
    reason: "busy",
    detail: "Python was busy with other analyses.",
  });

export const earlyPendingResult = (
  waited: Exclude<AwaitPendingJobResult, { kind: "done" }>,
): AnalysisResult =>
  waited.kind === "still-starting"
    ? stillStartingAnalysisResult()
    : waited.kind === "wait-timed-out"
      ? busyAnalysisResult()
      : endedBefore({ kind: "stopped" });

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

/** Tracks per-call start-wait (45 s) and overall wait (300 s) budgets across loop iterations (#4213). */
export function createWaitBudgets(startLimitMs: number, overallLimitMs = ANALYSIS_STUCK_START_MS) {
  const startedAt = performance.now();
  let startUsedMs = 0;
  return {
    startRemainingMs: () => Math.max(0, startLimitMs - Math.round(startUsedMs)),
    overallRemainingMs: () =>
      Math.max(0, overallLimitMs - Math.round(performance.now() - startedAt)),
    addStartWaitMs: (ms: number) => {
      startUsedMs += Math.max(0, ms);
    },
  };
}

export type WaitBudgets = ReturnType<typeof createWaitBudgets>;

/** Acquires a ready sandbox bounded by both the 45 s start-wait and 300 s overall wait budgets (#4213). */
export async function acquireSandboxWithinBudgets<T>(
  acquire: (
    signal: AbortSignal,
    onStarting?: () => void,
    waitLimitMs?: number,
  ) => Promise<AnalysisAcquireResult<T>>,
  signal: AbortSignal,
  budgets: WaitBudgets,
  onPhase?: (phase: "starting" | "running") => void,
) {
  const startNow = budgets.startRemainingMs();
  const overallNow = budgets.overallRemainingMs();
  if (overallNow <= 0) {
    return { kind: "result" as const, result: earlyPendingResult({ kind: "wait-timed-out" }) };
  }
  const t0 = performance.now();
  const acquired = await acquire(
    signal,
    () => onPhase?.("starting"),
    Math.min(startNow, overallNow),
  );
  budgets.addStartWaitMs(performance.now() - t0);
  if (acquired.kind === "ready") return acquired;
  const end = acquireFailureEnd(acquired);
  if (overallNow < startNow && end.kind === "unavailable" && end.reason === "starting") {
    return { kind: "result" as const, result: earlyPendingResult({ kind: "wait-timed-out" }) };
  }
  return { kind: "result" as const, result: endedBefore(end) };
}

/**
 * Starts one shared storage wipe on `sandbox`, closing it if clearing fails or passes `limitMs`
 * so an unwiped window is never reused (#4213). A late settlement of the old wipe is ignored and
 * cannot affect any replacement window.
 */
export function startSandboxStorageClean(
  sandbox: { cleaning: Promise<void> | null; cancelCleaning?: (() => void) | null },
  clearStorage: () => Promise<void>,
  onFailed: () => void,
  log: Pick<Logger, "error">,
  limitMs = ANALYSIS_STORAGE_CLEAN_LIMIT_MS,
): Promise<void> {
  if (sandbox.cleaning) return sandbox.cleaning;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finishTask: () => void = () => {};
  const task = new Promise<void>((resolve) => {
    finishTask = resolve;
  });
  const finish = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (sandbox.cleaning === task) {
      sandbox.cleaning = null;
      sandbox.cancelCleaning = null;
    }
    finishTask();
  };
  const failOnce = (message: string) => {
    if (settled) return;
    settled = true;
    log.error("analysis.clearStorageFailed", { message });
    onFailed();
    finish();
  };
  sandbox.cancelCleaning = () => {
    if (settled) return;
    settled = true;
    finish();
  };
  timer = setTimeout(
    () => failOnce(`Storage clear timed out after ${Math.round(limitMs / 1000)} s.`),
    limitMs,
  );
  if (typeof timer === "object" && "unref" in timer) timer.unref();
  void clearStorage().then(
    () => {
      if (settled) return;
      settled = true;
      finish();
    },
    (error: unknown) => {
      failOnce(error instanceof Error ? error.message : String(error));
    },
  );
  sandbox.cleaning = task;
  return task;
}

/** Waits for an in-flight storage wipe, returning an early result if aborted or over the overall limit (#4213). */
export async function waitForSandboxCleaning(
  cleaning: Promise<void> | null,
  signal: AbortSignal,
  limitMs: number,
): Promise<AnalysisResult | null> {
  if (!cleaning) return null;
  const cleaned = await awaitTaskWithAbort(cleaning, signal, limitMs);
  return cleaned.kind === "done" ? null : earlyPendingResult(cleaned);
}

/** Deduplicates `"starting"` / `"running"` phase updates and clears `"starting"` once Python is busy or wiping (#4213). */
export function createPhaseEmitter(onPhase?: (phase: "starting" | "running") => void) {
  let lastPhase: "starting" | "running" | null = null;
  const emit = onPhase
    ? (phase: "starting" | "running") => {
        if (phase === lastPhase) return;
        lastPhase = phase;
        onPhase(phase);
      }
    : undefined;
  return {
    emit,
    leaveStarting: () => {
      if (lastPhase === "starting") emit?.("running");
    },
  };
}

/** Waits for a previous job on the sandbox to finish and finalize, returning early on Stop/timeout (#4213). */
export async function waitBehindPendingJob<
  TPending extends {
    settledOutcome(): { outcome: AnalysisWaitOutcome; ms: number } | null;
  },
>(options: {
  existing: TPending;
  budgets: WaitBudgets;
  signal: AbortSignal;
  awaitJob: (
    pending: TPending,
    waitLimitMs: number,
    overallLimitMs: number,
  ) => Promise<AwaitPendingJobResult>;
  finalize: (outcome: AnalysisWaitOutcome, ms: number) => Promise<AnalysisResult>;
}): Promise<AnalysisResult | null> {
  const { existing, budgets, signal, awaitJob, finalize } = options;
  const settledPrev = existing.settledOutcome();
  let prevFinal: Promise<AnalysisResult>;
  if (settledPrev !== null) {
    prevFinal = finalize(settledPrev.outcome, settledPrev.ms);
  } else {
    const waitedPrev = await awaitJob(
      existing,
      budgets.startRemainingMs(),
      budgets.overallRemainingMs(),
    );
    if (waitedPrev.kind !== "done") return earlyPendingResult(waitedPrev);
    budgets.addStartWaitMs(waitedPrev.startWaitMs);
    prevFinal = finalize(waitedPrev.outcome, waitedPrev.ms);
  }
  const finPrev = await awaitTaskWithAbort(prevFinal, signal, budgets.overallRemainingMs());
  return finPrev.kind === "done" ? null : earlyPendingResult(finPrev);
}
