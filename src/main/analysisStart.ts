/**
 * Startup timeout, retry cooldown, and result parsing for the Pyodide Analysis window (./analysis; #4213).
 *
 * A failed start (timeout, page load error, or worker failing to initialize) places Python on a
 * bounded cooldown so an immediate follow-up `run_analysis` call fails at once instead of stalling
 * a second full timeout; once the cooldown passes or the runtime closes, the next call tries again.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "../core";
import { isRecord } from "../core/errors";
import {
  type AnalysisEnd,
  type AnalysisResult,
  type AnalysisVersions,
  noAnalysisOutput,
  readAnalysisEnd,
  readAnalysisOutput,
} from "../shared/analysis";
import type { AnalysisReply } from "../shared/analysisWindow";

/**
 * Maximum wait for Pyodide to start or load a job's extra packages. Provisional 45 s ceiling
 * pending 3-OS CI measurement via `specs.yml` on Linux, macOS, and Windows (#4213).
 */
export const ANALYSIS_START_LIMIT_MS = 45_000;

/** Wait after a start failure before retrying Python startup so immediate retries fail fast. */
export const ANALYSIS_START_COOLDOWN_MS = 5 * 60_000;

export type AnalysisWaitOutcome =
  | { kind: "reply"; reply: AnalysisReply }
  | { kind: "timed-out" }
  | { kind: "stopped" }
  | { kind: "memory" }
  | { kind: "no-start" }
  | { kind: "gone"; reason: string };

export interface AnalysisStartCooldown {
  /** Active failure message and remaining cooldown ms when retries should fail immediately; else null. */
  active(): { message: string; retryInMs: number } | null;
  recordFailure(message: string): void;
  clear(): void;
}

export function createAnalysisStartCooldown(
  cooldownMs = ANALYSIS_START_COOLDOWN_MS,
  clock: () => number = () => performance.now(),
): AnalysisStartCooldown {
  let until: number | null = null;
  let lastMessage = "Python didn't start in time.";

  return {
    active() {
      if (until === null) return null;
      const retryInMs = Math.round(until - clock());
      if (retryInMs <= 0) {
        until = null;
        return null;
      }
      return { message: lastMessage, retryInMs };
    },
    recordFailure(message: string) {
      lastMessage = message;
      until = clock() + cooldownMs;
    },
    clear() {
      until = null;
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
