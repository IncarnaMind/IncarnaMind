/**
 * Per-execution artifact paths, input timing breakdown, and multi-repeat index
 * helpers for the feel check (`e2e/feel.ts`, #1741).
 *
 * Kept pure (no Playwright/Electron runtime imports) so unit tests can verify
 * isolation and timing breakdowns directly.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

export interface ExecutionContext {
  testId?: string;
  title?: string;
  repeatEachIndex?: number;
  retry?: number;
  workerIndex?: number;
}

export interface FeelExecutionMeta {
  flow: string;
  executionId: string;
  testId: string | null;
  title: string | null;
  repeatEachIndex: number;
  retry: number;
  workerIndex: number;
  runDir: string;
  markdownPath: string;
  jsonPath: string;
  unseenPath: string;
  framesDir: string;
  videoPath: string;
  indexPath: string;
  topMarkdownPath: string;
  topJsonPath: string;
  topUnseenPath: string;
  topVideoPath: string;
}

export interface InputEventSample {
  at: number;
  duration: number;
  inputDelayMs: number;
  processingMs: number;
  presentationDelayMs: number;
  interactionId: number;
  on: string;
}

export interface LongTaskSample {
  at: number;
  duration: number;
  name: string;
  attribution: {
    containerType: string;
    containerId: string;
    containerName: string;
    containerSrc: string;
  }[];
}

export type InputWaitCause = "app" | "paint-only";

export interface ShiftSource {
  name: string;
  /** `data-testid` values of strict ancestors of the shifted element. */
  within: readonly string[];
  /** Optional element tag and rect change (`x,y w×h -> x,y w×h`) for diagnosing shifts. */
  detail?: string;
}

export interface ShiftEntry {
  at: number;
  value: number;
  hadRecentInput: boolean;
  sources: readonly ShiftSource[];
}

export interface RecordedShift {
  value: number;
  moved: string[];
  hadRecentInput?: true;
  details?: string[];
}

export interface InputDistribution {
  count: number;
  p50: number;
  p95: number;
  max: number;
  inputDelayP50: number;
  inputDelayP95: number;
  inputDelayMax: number;
  processingP50: number;
  processingP95: number;
  processingMax: number;
  presentationP50: number;
  presentationP95: number;
  presentationMax: number;
}

export interface ScreencastStats {
  frames: number;
  maxGapMs: number;
  p95GapMs: number;
  ackMaxMs: number;
}

export interface FeelIndexEntry {
  executionId: string;
  flow: string;
  testId: string | null;
  title: string | null;
  repeatEachIndex: number;
  retry: number;
  workerIndex: number;
  passed: boolean;
  failing: string[];
  slowestInput: {
    step: string;
    duration: number;
    inputDelayMs: number;
    processingMs: number;
    presentationDelayMs: number;
    on: string;
  } | null;
  screencast: ScreencastStats | null;
  runDir: string;
  markdownPath: string;
  jsonPath: string;
  videoPath: string | null;
  framesDir: string | null;
}

function roundTenth(value: number): number {
  return Math.max(0, Math.round(value * 10) / 10);
}

/** Splits an Event Timing entry into queued delay, JS processing, and paint wait. */
export function splitInputTiming(
  startTime: number,
  processingStart: number,
  processingEnd: number,
  duration: number,
): Pick<InputEventSample, "inputDelayMs" | "processingMs" | "presentationDelayMs"> {
  const inputDelayMs = roundTenth(processingStart - startTime);
  const processingMs = roundTenth(processingEnd - processingStart);
  const presentationDelayMs = roundTenth(startTime + duration - processingEnd);
  return { inputDelayMs, processingMs, presentationDelayMs };
}

/** Nearest-rank quantile for a non-empty numeric sample. */
export function quantile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return roundTenth(sorted[idx] ?? 0);
}

export function summarizeInputEvents(
  events: readonly InputEventSample[],
): InputDistribution | null {
  if (events.length === 0) return null;
  const durations = events.map((e) => e.duration);
  const delays = events.map((e) => e.inputDelayMs);
  const procs = events.map((e) => e.processingMs);
  const paints = events.map((e) => e.presentationDelayMs);
  return {
    count: events.length,
    p50: quantile(durations, 0.5),
    p95: quantile(durations, 0.95),
    max: roundTenth(Math.max(...durations)),
    inputDelayP50: quantile(delays, 0.5),
    inputDelayP95: quantile(delays, 0.95),
    inputDelayMax: roundTenth(Math.max(...delays)),
    processingP50: quantile(procs, 0.5),
    processingP95: quantile(procs, 0.95),
    processingMax: roundTenth(Math.max(...procs)),
    presentationP50: quantile(paints, 0.5),
    presentationP95: quantile(paints, 0.95),
    presentationMax: roundTenth(Math.max(...paints)),
  };
}

/**
 * Sums JS `processingMs` across all events sharing `event.interactionId` (e.g.
 * `pointerdown` + `pointerup` + `click`) so a click whose `pointerdown` waits
 * on `click`'s synchronous handler does not look like 0 ms of JS processing.
 */
export function interactionProcessingMsOf(
  event: Pick<InputEventSample, "interactionId" | "processingMs">,
  events: readonly InputEventSample[],
): number {
  if (event.interactionId === 0) return event.processingMs;
  let total = 0;
  for (const each of events) {
    if (each.interactionId === event.interactionId) total += each.processingMs;
  }
  return roundTenth(total);
}

/** Long tasks whose [at, at + duration] interval overlaps the input's [at, at + duration]. */
export function overlappingLongTasks(
  event: Pick<InputEventSample, "at" | "duration">,
  tasks: readonly LongTaskSample[],
): LongTaskSample[] {
  const end = event.at + event.duration;
  return tasks.filter((task) => task.at < end && task.at + task.duration > event.at);
}

/**
 * Tells a runner compositor paint wait apart from the app's own main-thread time:
 * - The app's own time for the interaction (`inputDelayMs + max(processingMs, interactionProcessingMs)`)
 *   stays within the 100 ms target.
 * - No single overlapping renderer long task froze the main thread (`<= 250 ms`).
 * - At least 85% of the total duration was spent waiting for the compositor to paint.
 */
export function classifyInputWait(sample: {
  duration: number;
  inputDelayMs: number;
  processingMs: number;
  interactionProcessingMs: number;
  presentationDelayMs: number;
  overlappingLongTasks: readonly LongTaskSample[];
}): InputWaitCause {
  const appWorkMs =
    sample.inputDelayMs + Math.max(sample.processingMs, sample.interactionProcessingMs);
  const maxLongTaskMs = sample.overlappingLongTasks.reduce(
    (longest, task) => Math.max(longest, task.duration),
    0,
  );
  if (
    appWorkMs <= 100 &&
    maxLongTaskMs <= 250 &&
    sample.duration > 0 &&
    sample.presentationDelayMs >= sample.duration * 0.85
  ) {
    return "paint-only";
  }
  return "app";
}

/**
 * Selects unexpected shifts for one step:
 * - Shifts without recent input are always unexpected, except what the action itself moves
 *   (`moves`): one shift for a single name, or the contiguous frames (`<= 100 ms`) of one
 *   multi-part transition (e.g. a split pane opening and its anchored popover repositioning).
 * - When `actedOn` is set (e.g. `"mind-editor"` on a typing step), shifts during recent input
 *   whose moved elements fall outside `actedOn` are also unexpected.
 */
export function unexpectedShiftsForStep(
  entries: readonly ShiftEntry[],
  options: { moves?: string | readonly string[]; actedOn?: string | readonly string[] } = {},
): RecordedShift[] {
  const acted =
    options.actedOn === undefined
      ? []
      : typeof options.actedOn === "string"
        ? [options.actedOn]
        : [...options.actedOn];
  const movedNames = (sources: readonly ShiftSource[]) => [
    ...new Set(sources.map((source) => source.name)),
  ];
  const noInput = entries.filter((shift) => shift.value > 0 && !shift.hadRecentInput);
  const excused = new Set<ShiftEntry>();
  if (typeof options.moves === "string") {
    const target = options.moves;
    const asked = noInput.find((shift) => {
      const names = movedNames(shift.sources);
      return names.length > 0 && names.every((each) => each === target);
    });
    if (asked) excused.add(asked);
  } else if (options.moves !== undefined && options.moves.length > 0) {
    const allowed = options.moves;
    let firstAt: number | null = null;
    for (const shift of noInput) {
      const names = movedNames(shift.sources);
      if (names.length === 0 || !names.every((each) => allowed.includes(each))) continue;
      if (firstAt === null) firstAt = shift.at;
      if (shift.at - firstAt <= 100) excused.add(shift);
    }
  }
  const detailsOf = (sources: readonly ShiftSource[]) =>
    sources.flatMap((source) => (source.detail ? [source.detail] : []));
  const out: RecordedShift[] = noInput
    .filter((shift) => !excused.has(shift))
    .map((shift) => {
      const details = detailsOf(shift.sources);
      return {
        value: shift.value,
        moved: movedNames(shift.sources),
        ...(details.length > 0 && { details }),
      };
    });
  if (acted.length > 0) {
    for (const shift of entries) {
      if (shift.value <= 0 || !shift.hadRecentInput) continue;
      const outsideSources = shift.sources.filter(
        (source) => source.name !== "(gone)" && !source.within.some((id) => acted.includes(id)),
      );
      const outside = [...new Set(outsideSources.map((source) => source.name))];
      if (outside.length > 0) {
        const details = detailsOf(outsideSources);
        out.push({
          value: shift.value,
          moved: outside,
          hadRecentInput: true,
          ...(details.length > 0 && { details }),
        });
      }
    }
  }
  return out;
}

/** Builds a unique, collision-free per-execution artifact layout under `baseFolder/runs/<flow>/<id>/`. */
export function resolveFeelExecution(
  baseFolder: string,
  flow: string,
  context: ExecutionContext | null,
): FeelExecutionMeta {
  const repeatEachIndex = context?.repeatEachIndex ?? 0;
  const retry = context?.retry ?? 0;
  const workerIndex = context?.workerIndex ?? 0;
  const testId = context?.testId ?? null;
  const title = context?.title ?? null;
  const executionId =
    context !== null
      ? `repeat-${repeatEachIndex}-retry-${retry}-worker-${workerIndex}${
          testId ? `-${createHash("sha1").update(testId).digest("hex").slice(0, 8)}` : ""
        }`
      : `standalone-${Date.now()}-${process.pid}`;
  const runDir = join(baseFolder, "runs", flow, executionId);
  return {
    flow,
    executionId,
    testId,
    title,
    repeatEachIndex,
    retry,
    workerIndex,
    runDir,
    markdownPath: join(runDir, `${flow}.md`),
    jsonPath: join(runDir, `${flow}.json`),
    unseenPath: join(runDir, `${flow}.unseen.txt`),
    framesDir: join(runDir, `${flow}-frames`),
    videoPath: join(runDir, `${flow}.mp4`),
    indexPath: join(baseFolder, `${flow}.index.json`),
    topMarkdownPath: join(baseFolder, `${flow}.md`),
    topJsonPath: join(baseFolder, `${flow}.json`),
    topUnseenPath: join(baseFolder, `${flow}.unseen.txt`),
    topVideoPath: join(baseFolder, `${flow}.mp4`),
  };
}

/**
 * Decides whether the current execution should write the convenience top-level
 * `test-results/feel/<flow>.*` files. A later passing repetition must never
 * overwrite an earlier failing repetition's top-level artifacts (#1741).
 */
export async function shouldWriteTopLevel(
  topJsonPath: string,
  currentFailed: boolean,
): Promise<boolean> {
  if (!existsSync(topJsonPath)) return true;
  try {
    const existing = JSON.parse(await readFile(topJsonPath, "utf8")) as {
      failing?: unknown[];
      problems?: unknown[];
    };
    const existingFailed = Array.isArray(existing.failing)
      ? existing.failing.length > 0
      : Array.isArray(existing.problems) && existing.problems.length > 0;
    if (existingFailed) return false;
    return currentFailed;
  } catch {
    return true;
  }
}

/** Upserts one execution's summary entry into `test-results/feel/<flow>.index.json`. */
export async function updateFeelIndex(
  baseFolder: string,
  meta: FeelExecutionMeta,
  entry: Omit<
    FeelIndexEntry,
    "runDir" | "markdownPath" | "jsonPath" | "videoPath" | "framesDir"
  > & {
    hasVideo: boolean;
    hasFrames: boolean;
  },
): Promise<void> {
  await mkdir(baseFolder, { recursive: true });
  let existing: { flow: string; executions: FeelIndexEntry[] } = {
    flow: meta.flow,
    executions: [],
  };
  try {
    const parsed = JSON.parse(await readFile(meta.indexPath, "utf8")) as {
      flow?: string;
      executions?: FeelIndexEntry[];
    };
    if (Array.isArray(parsed.executions)) {
      existing = { flow: meta.flow, executions: parsed.executions };
    }
  } catch {
    // First execution for this flow.
  }
  const rel = (path: string) => relative(baseFolder, path).replaceAll("\\", "/");
  const nextEntry: FeelIndexEntry = {
    executionId: entry.executionId,
    flow: entry.flow,
    testId: entry.testId,
    title: entry.title,
    repeatEachIndex: entry.repeatEachIndex,
    retry: entry.retry,
    workerIndex: entry.workerIndex,
    passed: entry.passed,
    failing: entry.failing,
    slowestInput: entry.slowestInput,
    screencast: entry.screencast,
    runDir: rel(meta.runDir),
    markdownPath: rel(meta.markdownPath),
    jsonPath: rel(meta.jsonPath),
    videoPath: entry.hasVideo ? rel(meta.videoPath) : null,
    framesDir: entry.hasFrames ? rel(meta.framesDir) : null,
  };
  const rest = existing.executions.filter((each) => each.executionId !== nextEntry.executionId);
  const executions = [...rest, nextEntry].sort(
    (a, b) =>
      a.repeatEachIndex - b.repeatEachIndex ||
      a.retry - b.retry ||
      a.workerIndex - b.workerIndex ||
      a.executionId.localeCompare(b.executionId),
  );
  await writeFile(meta.indexPath, JSON.stringify({ flow: meta.flow, executions }, null, 2));
}
