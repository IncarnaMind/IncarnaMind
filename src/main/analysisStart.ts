/**
 * Bounded-wait startup coordinator and result parsing for the Pyodide Analysis window (./analysis; #4213).
 *
 * The 45 s wait limit bounds how long one call waits for Python to finish starting, NOT the start
 * itself: when the wait limit expires, the call answers in plain words that Python is still
 * starting while the single start continues in the background. A follow-up call joins the same
 * in-flight start and waits only for the remainder. Only a real failure (process exit, page load
 * error, worker error) marks startup failed and clears the slot so the next call starts once more.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AnalysisRuntime, Logger } from "../core";
import { isRecord } from "../core/errors";
import {
  type AnalysisEnd,
  type AnalysisJob,
  type AnalysisResult,
  type AnalysisVersions,
  noAnalysisOutput,
  readAnalysisEnd,
  readAnalysisOutput,
} from "../shared/analysis";
import type { AnalysisReady, AnalysisReply } from "../shared/analysisWindow";

/**
 * Maximum time one `run_analysis` call waits for Python to finish starting (45 s). Grounded in
 * ADR-0023 (3.6–6.2 s cold Pyodide across Linux, macOS, Windows), ADR-0025 (1.8–6.8 s extra
 * packages), and Linux smoke logs (#4213). Bounds the User's wait, not the start itself.
 */
export const ANALYSIS_START_WAIT_MS = 45_000;

/**
 * Upper bound before a start or job-take that never answers is treated as wedged and cleaned up
 * (5 min = 300 s). Shared by the start coordinator, first/spare job-take cleanup, and
 * `runAnalysisUntilStarted` (engine check) (#4213).
 */
export const ANALYSIS_STUCK_START_MS = 5 * 60_000;

export type AnalysisWaitOutcome =
  | { kind: "reply"; reply: AnalysisReply }
  | { kind: "timed-out" }
  | { kind: "stopped" }
  | { kind: "memory" }
  | { kind: "no-start" }
  | { kind: "gone"; reason: string };

export interface AnalysisStartHandle<T> {
  /** Resolves when Python is ready or fails for a real reason (process exit, load/worker error). */
  readonly ready: Promise<AnalysisReady>;
  /** True once `ready` has resolved with `{ ok: true }`. */
  readonly isReady: boolean;
  /** The underlying sandbox instance. */
  readonly value: T;
  /** Terminates the sandbox window/process. */
  close(reason: string): void;
}

export type AnalysisAcquireResult<T> =
  | { kind: "ready"; sandbox: T; handle: AnalysisStartHandle<T> }
  | { kind: "still-starting"; elapsedMs: number; waitLimitMs: number }
  | { kind: "failed"; message: string }
  | { kind: "stopped" };

export const acquireFailureEnd = <T>(
  acquired: Exclude<AnalysisAcquireResult<T>, { kind: "ready" }>,
): AnalysisEnd =>
  acquired.kind === "stopped"
    ? { kind: "stopped" }
    : acquired.kind === "still-starting"
      ? { kind: "unavailable", reason: "starting", detail: "Python is still starting." }
      : { kind: "unavailable", reason: "start", detail: acquired.message };

export interface AnalysisStartCoordinatorOptions<T> {
  start(): AnalysisStartHandle<T>;
  log: Pick<Logger, "info" | "error">;
  waitLimitMs?: number;
  stuckStartMs?: number;
  /** Called once when a started handle finishes booting cleanly (e.g. to arm idle cleanup). */
  onReady?(handle: AnalysisStartHandle<T>): void;
  clock?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface AnalysisStartCoordinator<T> {
  acquire(
    signal: AbortSignal,
    onStarting?: () => void,
    waitLimitMsOverride?: number,
  ): Promise<AnalysisAcquireResult<T>>;
  /** Closes `handle` if it is still current, and starts a replacement immediately when `again` is true. */
  replace(handle: AnalysisStartHandle<T>, again: boolean): void;
  /** Closes the current handle if idle (only when already ready, never mid-start). */
  closeIfIdle(): void;
  /** Closes any running or starting handle and wakes all pending waiters (app quit). */
  close(): void;
}

export function createAnalysisStartCoordinator<T>(
  options: AnalysisStartCoordinatorOptions<T>,
): AnalysisStartCoordinator<T> {
  const waitLimitMs = options.waitLimitMs ?? ANALYSIS_START_WAIT_MS;
  const stuckStartMs = options.stuckStartMs ?? ANALYSIS_STUCK_START_MS;
  const clock = options.clock ?? (() => performance.now());
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;

  type StartEntry = {
    handle: AnalysisStartHandle<T>;
    startedAt: number;
    stuckTimer: ReturnType<typeof setTimeout> | undefined;
    stuckWaiters: Set<(message: string) => void>;
    stuck: boolean;
  };
  let current: StartEntry | null = null;
  let closed = false;
  const onCloseWaiters = new Set<() => void>();

  const clearStuckTimer = (entry: StartEntry | null) => {
    if (entry?.stuckTimer !== undefined) {
      clearTimer(entry.stuckTimer);
      entry.stuckTimer = undefined;
    }
  };

  const beginStart = () => {
    const handle = options.start();
    const entry: StartEntry = {
      handle,
      startedAt: clock(),
      stuckTimer: undefined,
      stuckWaiters: new Set(),
      stuck: false,
    };
    entry.stuckTimer = setTimer(() => {
      entry.stuckTimer = undefined;
      if (closed || current !== entry || entry.handle.isReady) return;
      entry.stuck = true;
      current = null;
      const elapsedMs = Math.max(0, Math.round(clock() - entry.startedAt));
      const message = "Python didn't start in time.";
      options.log.error("analysis.startFailed", { message, elapsedMs, limitMs: stuckStartMs });
      for (const fail of [...entry.stuckWaiters]) fail(message);
      entry.stuckWaiters.clear();
      handle.close("closed");
    }, stuckStartMs);
    current = entry;
    void handle.ready.then((state) => {
      clearStuckTimer(entry);
      if (closed || current !== entry || entry.stuck) return;
      if (state.ok) {
        options.onReady?.(handle);
      } else {
        current = null;
        handle.close("closed");
      }
    });
    return entry;
  };

  return {
    async acquire(signal, onStarting, waitLimitMsOverride) {
      if (closed || signal.aborted) return { kind: "stopped" };
      const entry = current ?? beginStart();
      if (entry.handle.isReady) {
        return { kind: "ready", sandbox: entry.handle.value, handle: entry.handle };
      }
      onStarting?.();
      const effectiveWaitMs = waitLimitMsOverride ?? waitLimitMs;
      if (effectiveWaitMs <= 0) {
        const elapsedMs = Math.max(0, Math.round(clock() - entry.startedAt));
        options.log.info("analysis.stillStarting", { waitLimitMs: 0, elapsedMs });
        return { kind: "still-starting", elapsedMs, waitLimitMs: 0 };
      }
      return new Promise<AnalysisAcquireResult<T>>((resolve) => {
        let settled = false;
        const finish = (result: AnalysisAcquireResult<T>) => {
          if (settled) return;
          settled = true;
          clearTimer(timer);
          signal.removeEventListener("abort", onAbort);
          onCloseWaiters.delete(onClose);
          entry.stuckWaiters.delete(onStuck);
          resolve(result);
        };
        const onAbort = () => finish({ kind: "stopped" });
        const onClose = () => finish({ kind: "stopped" });
        const onStuck = (message: string) => finish({ kind: "failed", message });
        const timer = setTimer(() => {
          const elapsedMs = Math.max(0, Math.round(clock() - entry.startedAt));
          options.log.info("analysis.stillStarting", { waitLimitMs: effectiveWaitMs, elapsedMs });
          finish({ kind: "still-starting", elapsedMs, waitLimitMs: effectiveWaitMs });
        }, effectiveWaitMs);
        signal.addEventListener("abort", onAbort, { once: true });
        onCloseWaiters.add(onClose);
        entry.stuckWaiters.add(onStuck);
        void entry.handle.ready.then((state) => {
          if (closed) {
            finish({ kind: "stopped" });
          } else if (entry.stuck) {
            finish({ kind: "failed", message: "Python didn't start in time." });
          } else if (state.ok) {
            finish({ kind: "ready", sandbox: entry.handle.value, handle: entry.handle });
          } else {
            finish({ kind: "failed", message: state.message });
          }
        });
      });
    },

    replace(handle, again) {
      if (current?.handle !== handle) return;
      clearStuckTimer(current);
      current = null;
      handle.close("closed");
      if (again && !closed) beginStart();
    },

    closeIfIdle() {
      if (!current?.handle.isReady) return;
      clearStuckTimer(current);
      const handle = current.handle;
      current = null;
      handle.close("closed");
    },

    close() {
      if (closed) return;
      closed = true;
      for (const wake of [...onCloseWaiters]) wake();
      onCloseWaiters.clear();
      const active = current;
      clearStuckTimer(active);
      current = null;
      active?.handle.close("closed");
    },
  };
}

export function analysisVersionsIn(
  folder: string,
  helper: string,
  appVersion: string,
  log: Logger,
): AnalysisVersions | null {
  try {
    const read: unknown = JSON.parse(readFileSync(join(folder, "packages.json"), "utf8"));
    if (!isRecord(read) || typeof read.pyodide !== "string" || typeof read.python !== "string") {
      throw new Error("packages.json doesn't say which Pyodide and Python it holds.");
    }
    const packages: Record<string, string> = {};
    for (const each of Array.isArray(read.packages) ? read.packages : []) {
      if (isRecord(each) && typeof each.name === "string" && typeof each.version === "string") {
        packages[each.name] = each.version;
      }
    }
    return {
      language: "python",
      languageVersion: read.python,
      runtime: `Pyodide ${read.pyodide}`,
      packages,
      helper: createHash("sha256").update(helper).digest("hex"),
      app: appVersion,
    };
  } catch (error) {
    log.warn("analysis.noFiles", {
      folder,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function parseAnalysisWorkerResult(text: string, ms: number): AnalysisResult {
  let read: unknown = null;
  try {
    read = JSON.parse(text);
  } catch {
    read = null;
  }
  const end = isRecord(read) ? readAnalysisEnd(read.end) : null;
  if (!end || !isRecord(read)) {
    return {
      end: {
        kind: "error",
        message: "The analysis gave back something that isn't a result.",
        line: null,
      },
      output: noAnalysisOutput(),
      ms,
    };
  }
  return { end, output: readAnalysisOutput(read.output), ms };
}

export function endForWaitOutcome(
  outcome: Exclude<AnalysisWaitOutcome, { kind: "reply" }>,
  limitMs: number,
): AnalysisEnd {
  switch (outcome.kind) {
    case "timed-out":
      return { kind: "timed-out", limitMs };
    case "stopped":
      return { kind: "stopped" };
    case "memory":
      return { kind: "out-of-memory" };
    case "no-start":
      return { kind: "unavailable", reason: "start", detail: "Python didn't start in time." };
    case "gone":
      return outcome.reason === "oom"
        ? { kind: "out-of-memory" }
        : outcome.reason === "closed"
          ? { kind: "stopped" }
          : { kind: "crashed" };
  }
}

/**
 * Runs an analysis job through `runtime`, rejoining the same in-flight Python start while the
 * runtime answers `unavailable` (`reason: "starting"`) up to `maxWaitMs`, as the packaged engine
 * check waits through a slow first start (#4213). Any real failure returns at once.
 */
export async function runAnalysisUntilStarted(
  runtime: Pick<AnalysisRuntime, "run">,
  job: AnalysisJob,
  signal: AbortSignal,
  maxWaitMs = ANALYSIS_STUCK_START_MS,
  clock: () => number = () => performance.now(),
): Promise<AnalysisResult> {
  const deadline = clock() + maxWaitMs;
  let result = await runtime.run(job, signal);
  while (
    !signal.aborted &&
    result.end.kind === "unavailable" &&
    result.end.reason === "starting" &&
    clock() < deadline
  ) {
    result = await runtime.run(job, signal);
  }
  return result;
}
