/**
 * How to run the feel check and what to do when it fails: docs/agents/checks.md › The feel check.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { type LaunchOptions, launchApp } from "./app";
import {
  classifyInputWait,
  type ExecutionContext,
  type FeelExecutionMeta,
  type InputDistribution,
  type InputEventSample,
  type InputWaitCause,
  interactionProcessingMsOf,
  type LongTaskSample,
  overlappingLongTasks,
  quantile,
  type RecordedShift,
  resolveFeelExecution,
  type ScreencastStats,
  type ShiftEntry,
  type ShiftSource,
  shouldWriteTopLevel,
  summarizeInputEvents,
  unexpectedShiftsForStep,
  updateFeelIndex,
} from "./feelArtifacts";

/** A step's layout shifts that no recent input caused fail above this sum: less is rounding. */
export const SHIFT_LIMIT = 0.001;
/**
 * Input to next paint above which a step fails. The target is 100 ms on a laptop; CI's runners
 * are two to five times slower and share their cores, so the build fails only five times over.
 */
export const INPUT_CEILING_MS = 500;
/** A long task above which a step fails: ten times the 100 ms target, never reached by chance. */
export const LONG_TASK_CEILING_MS = 1000;

export const FEEL_FOLDER = join(__dirname, "..", "test-results", "feel");

/**
 * A problem main has today, filed as its issue, bounded by what was measured: one that is worse,
 * or in another step, still fails. A shift's bound holds under `SHIFT_LIMIT` too. A time's bound
 * is twice the slowest CI measured, since runners vary two to five times. `sometimes`: it
 * depends on timing, so a run without it doesn't make the entry stale. Remove the entry in the
 * pull request that closes the issue.
 */
type Known = { flow: string; step: string; issue: number; sometimes?: true } & (
  | { kind: "shift"; moved: readonly string[]; max: number }
  | {
      kind: "focus";
      landed: string;
    }
  | { kind: "input" | "long-task"; max: number }
);

/** Slow steps fail only on CI, whose ceilings they were set for: a busy laptop varies too much. */
const TIMES_FAIL = process.env.CI !== undefined;

export const KNOWN: readonly Known[] = [
  {
    flow: "meeting",
    step: "open live transcript",
    kind: "shift",
    moved: ["transcript-partial", "(gone)"],
    max: 0.025,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "meeting",
    step: "live transcript grows",
    kind: "shift",
    moved: ["transcript-partial", "(gone)"],
    max: 0.03,
    issue: 5269,
  },
  {
    flow: "meeting",
    step: "stop and write notes",
    kind: "shift",
    moved: ["mind-editor", "meeting-fill-line"],
    max: 0.008,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "meeting",
    step: "start a meeting",
    kind: "shift",
    moved: ["tab-group", "tab-list", "mind-tab"],
    max: 0.006,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "first-run",
    step: "finish setup",
    kind: "shift",
    moved: ["tab-group", "answer", "citation-chip-text"],
    max: 0.015,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "first-run",
    step: "open and check the file",
    kind: "shift",
    moved: [
      "note-check-place",
      "pdf-zoom-in",
      "pdf-zoom-out",
      "pdf-fit-width",
      "pdf-next-page",
      "file-every-result",
      "file-check-card",
    ],
    max: 0.003,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "first-open",
    step: "open a Citation",
    kind: "shift",
    moved: [
      "citation-card",
      "applied-change-card",
      "applied-change-narrow",
      "note-controls",
      "tab-group",
      "note-ask-box",
      "mind-pane",
    ],
    max: 0.5,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "chinese",
    step: "open Settings in Chinese",
    kind: "shift",
    moved: [
      "mind-pane",
      "saved-web-pages-settings",
      "notification-settings",
      "evidence-settings",
      "background-settings",
      "author-name-settings",
    ],
    max: 0.04,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "chinese",
    step: "compose Chinese through IME",
    kind: "shift",
    moved: ["mind-pane", "mind-editor"],
    max: 0.012,
    issue: 5269,
    sometimes: true,
  },
  {
    flow: "settings",
    step: "change the model",
    kind: "shift",
    moved: [
      "check-decision-settings",
      "rerank-settings",
      "check-writes-settings",
      "model-default-row-transcription",
      "ai-document-search",
    ],
    max: 0.02,
    issue: 5269,
    sometimes: true,
  },
];

interface StepRecord {
  name: string;
  fromMs: number;
  toMs: number;
  shifts: RecordedShift[];
  inputMs: number | null;
  /** What the slowest input was: its event and the element it reached. */
  inputOn: string | null;
  slowestInput:
    | (InputEventSample & {
        interactionProcessingMs: number;
        overlappingLongTasks: LongTaskSample[];
        cause: InputWaitCause;
      })
    | null;
  inputStats: InputDistribution | null;
  /** Total dispatched input events in the step, including fast (<16 ms) inputs. */
  dispatchedInputs: number;
  inputs: InputEventSample[];
  longTasks: number[];
  overBudgetTasks: LongTask[];
  focus: string | null;
}

type Problem = { step: string } & (
  | { kind: "shift"; value: number; moved: string[] }
  | { kind: "focus"; at: string; expected: string }
  | {
      kind: "input";
      ms: number;
      on: string;
      inputDelayMs?: number;
      processingMs?: number;
      interactionProcessingMs?: number;
      presentationDelayMs?: number;
      overlappingLongTasks?: number;
      cause?: InputWaitCause;
    }
  | { kind: "long-task"; ms: number }
);

function detailOf(problem: Problem): string {
  switch (problem.kind) {
    case "shift":
      return `${problem.value.toFixed(4)} moving ${problem.moved.join(", ") || "(unknown)"}`;
    case "focus":
      return `on ${problem.at}, not the expected ${problem.expected}`;
    case "input": {
      const split =
        problem.inputDelayMs !== undefined &&
        problem.processingMs !== undefined &&
        problem.presentationDelayMs !== undefined
          ? `delay ${Math.round(problem.inputDelayMs)} ms, processing ${Math.round(problem.processingMs)} ms${
              problem.interactionProcessingMs !== undefined &&
              problem.interactionProcessingMs > problem.processingMs + 0.5
                ? ` (interaction ${Math.round(problem.interactionProcessingMs)} ms)`
                : ""
            }, paint ${Math.round(problem.presentationDelayMs)} ms${
              problem.overlappingLongTasks !== undefined
                ? `, ${problem.overlappingLongTasks} long ${problem.overlappingLongTasks === 1 ? "task" : "tasks"}`
                : ""
            }${problem.cause === "paint-only" ? " [paint-only wait]" : ""}; `
          : "";
      return `${Math.round(problem.ms)} ms to next paint (${split}${problem.on})`;
    }
    case "long-task":
      return `${Math.round(problem.ms)} ms`;
  }
}

function excuses(known: Known, problem: Problem): boolean {
  if (known.step !== problem.step || known.kind !== problem.kind) return false;
  switch (problem.kind) {
    case "shift":
      return (
        known.kind === "shift" &&
        problem.value <= known.max &&
        problem.moved.every((each) => known.moved.includes(each))
      );
    case "focus":
      return (
        known.kind === "focus" &&
        (problem.at === known.landed || problem.at.startsWith(`${known.landed} `))
      );
    default:
      return (known.kind === "input" || known.kind === "long-task") && problem.ms <= known.max;
  }
}

interface LongTask {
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

interface FeelEntries {
  shifts: ShiftEntry[];
  events: InputEventSample[];
  dispatchedTimes: number[];
  longTasks: LongTask[];
  take(): void;
}

/** The inputs the browser times as interactions, which a flow's slowest is chosen from. */
const INPUT_EVENTS = [
  "pointerdown",
  "pointerup",
  "pointercancel",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "keydown",
  "keypress",
  "keyup",
  "beforeinput",
  "input",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "dragstart",
  "dragend",
  "drop",
  "touchstart",
  "touchend",
];

async function observe(window: Page): Promise<void> {
  await window.evaluate((inputEvents) => {
    const holder = globalThis as unknown as { feel?: FeelEntries };
    if (holder.feel) return;
    const describeSource = (node: Node | null): ShiftSource => {
      const element = node instanceof Element ? node : (node?.parentElement ?? null);
      if (!element) return { name: "(gone)", within: [] };
      const named = element.closest("[data-testid]");
      const name = named
        ? (named.getAttribute("data-testid") ?? "")
        : `${element.tagName.toLowerCase()}${
            element.classList.length > 0 ? `.${[...element.classList].slice(0, 2).join(".")}` : ""
          }`;
      const within: string[] = [];
      for (let cur = element.parentElement; cur; cur = cur.parentElement) {
        const id = cur.getAttribute("data-testid");
        if (id) within.push(id);
      }
      return { name, within };
    };
    // TypeScript's DOM types have no layout shift yet.
    const isShift = (
      entry: PerformanceEntry,
    ): entry is PerformanceEntry & {
      value: number;
      hadRecentInput: boolean;
      sources?: { node: Node | null }[];
    } => "value" in entry && "hadRecentInput" in entry;
    const onShifts = (entries: PerformanceEntryList) => {
      for (const shift of entries) {
        if (!isShift(shift)) continue;
        feel.shifts.push({
          at: shift.startTime,
          value: shift.value,
          hadRecentInput: shift.hadRecentInput,
          sources: (shift.sources ?? []).map((source) => describeSource(source.node)),
        });
      }
    };
    const onLongTasks = (entries: PerformanceEntryList) => {
      for (const entry of entries) {
        const { attribution = [] } = entry.toJSON() as Pick<LongTask, "attribution">;
        feel.longTasks.push({
          at: entry.startTime,
          duration: entry.duration,
          name: entry.name,
          attribution,
        });
      }
    };
    // What an input reached, written down as it is dispatched: by the time the timing entry
    // arrives its target may be gone from the page or have changed its attributes.
    const dispatched = new Map<string, { at: number; on: string }[]>();
    const nameOf = (target: EventTarget | null): string => {
      if (!(target instanceof Element)) {
        return target === document ? "document" : target === globalThis ? "window" : "(no element)";
      }
      const own = ["type", "role", "data-testid"].flatMap((attribute) => {
        const value = target.getAttribute(attribute);
        return value === null ? [] : [`[${attribute}=${value}]`];
      });
      const classes = [...target.classList].slice(0, 2).join(".");
      const within = target.parentElement?.closest("[data-testid]")?.getAttribute("data-testid");
      return `${target.tagName.toLowerCase()}${own.join("") || (classes ? `.${classes}` : "")}${within ? ` in ${within}` : ""}`;
    };
    for (const type of inputEvents) {
      globalThis.addEventListener(
        type,
        (event) => {
          const seen = dispatched.get(type) ?? [];
          seen.push({ at: event.timeStamp, on: nameOf(event.target) });
          dispatched.set(type, seen.slice(-64));
          feel.dispatchedTimes.push(event.timeStamp);
        },
        { capture: true, passive: true },
      );
    }
    const onEvents = (entries: PerformanceEntryList) => {
      for (const event of entries) {
        if (!(event instanceof PerformanceEventTiming) || event.interactionId === 0) continue;
        const same = (dispatched.get(event.name) ?? []).filter(
          (each) => Math.abs(each.at - event.startTime) < 1,
        );
        const nearest = same.sort(
          (a, b) => Math.abs(a.at - event.startTime) - Math.abs(b.at - event.startTime),
        )[0];
        const roundTenth = (value: number) => Math.max(0, Math.round(value * 10) / 10);
        feel.events.push({
          at: event.startTime,
          duration: event.duration,
          inputDelayMs: roundTenth(event.processingStart - event.startTime),
          processingMs: roundTenth(event.processingEnd - event.processingStart),
          presentationDelayMs: roundTenth(event.startTime + event.duration - event.processingEnd),
          interactionId: event.interactionId,
          on: `${event.name} on ${nearest?.on ?? "(a target from before the check began)"}`,
        });
      }
    };
    const shifts = new PerformanceObserver((list) => onShifts(list.getEntries()));
    const longTasks = new PerformanceObserver((list) => onLongTasks(list.getEntries()));
    const events = new PerformanceObserver((list) => onEvents(list.getEntries()));
    const feel: FeelEntries = {
      shifts: [],
      events: [],
      dispatchedTimes: [],
      longTasks: [],
      take: () => {
        onShifts(shifts.takeRecords());
        onLongTasks(longTasks.takeRecords());
        onEvents(events.takeRecords());
      },
    };
    holder.feel = feel;
    shifts.observe({ type: "layout-shift", buffered: true });
    longTasks.observe({ type: "longtask", buffered: true });
    // Every input slower than a frame, not only those over the default 104 ms.
    const everyInput: PerformanceObserverInit & { durationThreshold: number } = {
      type: "event",
      buffered: true,
      durationThreshold: 16,
    };
    events.observe(everyInput);
  }, INPUT_EVENTS);
}

// Two frames: what the last step changed has been painted by then.
const paintedAt = (window: Page) =>
  window.evaluate(
    () =>
      new Promise<number>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now()))),
      ),
  );

const entriesBetween = (window: Page, from: number, to: number) =>
  window.evaluate(
    ({ from, to }) => {
      const { feel } = globalThis as unknown as { feel: FeelEntries };
      feel.take();
      const inside = (entry: { at: number }) => entry.at >= from && entry.at < to;
      return {
        shifts: feel.shifts.filter(inside),
        events: feel.events.filter(inside),
        dispatchedInputs: feel.dispatchedTimes.filter((at) => at >= from && at < to).length,
        longTasks: feel.longTasks.filter(inside),
      };
    },
    { from, to },
  );

// Named by test id and the start of the text, so two rows of one kind tell apart.
const focusOn = (target: Locator) =>
  target.evaluate((expected) => {
    const named = (element: Element) => {
      const near = element.closest("[data-testid]") ?? element;
      const id = near.getAttribute("data-testid") ?? near.tagName.toLowerCase();
      const text = near.textContent?.trim().slice(0, 24);
      return text ? `${id} “${text}”` : id;
    };
    const active = document.activeElement;
    return {
      at: !active || active === document.body ? "body" : named(active),
      expected: named(expected),
      onTarget: active !== null && (expected === active || expected.contains(active)),
    };
  });

function currentExecutionContext(): ExecutionContext | null {
  try {
    const info = test.info();
    return {
      testId: info.testId,
      title: info.title,
      repeatEachIndex: info.repeatEachIndex,
      retry: info.retry,
      workerIndex: info.workerIndex,
    };
  } catch {
    return null;
  }
}

export interface FeelFinishResult {
  failing: string[];
  stale: string[];
  unseen: string[];
  meta: FeelExecutionMeta;
  wroteTopLevel: boolean;
  slowestInput: {
    step: string;
    duration: number;
    inputDelayMs: number;
    processingMs: number;
    presentationDelayMs: number;
    on: string;
  } | null;
}

export interface StepOptions {
  /** Names what the action itself moves once, when it lands >500 ms after the key. */
  moves?: string;
  /**
   * Names the `data-testid` container(s) the step types into: shifts during recent input
   * (`hadRecentInput: true`) whose moved elements fall outside these containers fail the step.
   */
  actedOn?: string | readonly string[];
}

export interface Feel {
  /**
   * Runs one step of the flow, its action waiting for the state it leads to, and records it.
   * `moves` names what the action itself moves, once: the browser takes that for a shift nobody
   * asked for when it lands more than 500 ms after the key. `actedOn` enables checking shifts
   * during recent input outside what the step acted on.
   */
  step(name: string, action: () => Promise<void>, options?: StepOptions): Promise<void>;
  /** After a close, a create or a delete: focus must be on `target`, never on the page body. */
  expectFocus(step: string, target: Locator): Promise<void>;
  /**
   * Records what is left and writes the report under the execution's unique artifact directory.
   * `failing`: what no known entry excuses. `stale`: shift and focus entries that didn't happen.
   * `unseen`: the known times, and focus that depends on timing, that didn't happen this run.
   */
  finish(options?: { attach?: boolean }): Promise<FeelFinishResult>;
}

/** Starts recording a flow in `window`, from now: what happened before its first step is its "start". */
export async function feelOf(
  window: Page,
  flow: string,
  meta: FeelExecutionMeta = resolveFeelExecution(FEEL_FOLDER, flow, currentExecutionContext()),
): Promise<Feel> {
  await observe(window);
  const steps: StepRecord[] = [];
  const problems: Problem[] = [];
  let from = 0;

  const record = async (name: string, options: StepOptions = {}) => {
    const to = await paintedAt(window);
    const stepFrom = from;
    const entries = await entriesBetween(window, stepFrom, to);
    from = to;
    const shifts = unexpectedShiftsForStep(entries.shifts, options);
    const slowest = entries.events.reduce<InputEventSample | null>(
      (most, event) => (most === null || event.duration > most.duration ? event : most),
      null,
    );
    const detailFor = (event: InputEventSample) => {
      const interactionProcessingMs = interactionProcessingMsOf(event, entries.events);
      const overlapping = overlappingLongTasks(event, entries.longTasks);
      return {
        ...event,
        interactionProcessingMs,
        overlappingLongTasks: overlapping,
        cause: classifyInputWait({
          duration: event.duration,
          inputDelayMs: event.inputDelayMs,
          processingMs: event.processingMs,
          interactionProcessingMs,
          presentationDelayMs: event.presentationDelayMs,
          overlappingLongTasks: overlapping,
        }),
      };
    };
    const slowestDetails = slowest ? detailFor(slowest) : null;
    // Classify every input over the ceiling so a slower runner paint wait cannot hide an app-bound
    // input over 500 ms in the same step.
    const overCeiling = entries.events
      .filter((event) => event.duration > INPUT_CEILING_MS)
      .map(detailFor);
    const failingInput =
      overCeiling
        .filter((each) => each.cause === "app")
        .reduce<ReturnType<typeof detailFor> | null>(
          (most, event) => (most === null || event.duration > most.duration ? event : most),
          null,
        ) ??
      (slowestDetails !== null && slowestDetails.duration > INPUT_CEILING_MS
        ? slowestDetails
        : null);
    const input = slowest?.duration ?? null;
    const longTasks = entries.longTasks.map((task) => task.duration);
    steps.push({
      name,
      fromMs: stepFrom,
      toMs: to,
      shifts,
      inputMs: input,
      inputOn: slowest?.on ?? null,
      slowestInput: slowestDetails,
      inputStats: summarizeInputEvents(entries.events),
      dispatchedInputs: entries.dispatchedInputs,
      inputs: entries.events,
      longTasks,
      overBudgetTasks: entries.longTasks.filter((task) => task.duration > LONG_TASK_CEILING_MS),
      focus: null,
    });
    // Summed over the step: two small shifts in one frame move as much as one big one.
    const shifted = shifts.reduce((sum, each) => sum + each.value, 0);
    const bounded = KNOWN.some(
      (known) => known.flow === flow && known.step === name && known.kind === "shift",
    );
    if (shifted > SHIFT_LIMIT || (bounded && shifted > 0)) {
      const moved = [...new Set(shifts.flatMap((each) => each.moved))];
      problems.push({ kind: "shift", step: name, value: shifted, moved });
    }
    if (failingInput !== null) {
      problems.push({
        kind: "input",
        step: name,
        ms: failingInput.duration,
        on: failingInput.on,
        inputDelayMs: failingInput.inputDelayMs,
        processingMs: failingInput.processingMs,
        interactionProcessingMs: failingInput.interactionProcessingMs,
        presentationDelayMs: failingInput.presentationDelayMs,
        overlappingLongTasks: failingInput.overlappingLongTasks.length,
        cause: failingInput.cause,
      });
    }
    for (const ms of longTasks.filter((each) => each > LONG_TASK_CEILING_MS)) {
      problems.push({ kind: "long-task", step: name, ms });
    }
  };

  return {
    async step(name, action, options = {}) {
      if (steps.length === 0) await record("start");
      await test.step(`${flow}: ${name}`, action);
      await record(name, options);
    },

    async expectFocus(step, target) {
      const { at, expected, onTarget } = await focusOn(target);
      const last = steps.findLast((each) => each.name === step);
      if (last) last.focus = at;
      if (!onTarget) problems.push({ kind: "focus", step, at, expected });
    },

    async finish(options?: { attach?: boolean }) {
      await record("end");
      const listed = KNOWN.filter((each) => each.flow === flow);
      const knownFor = (problem: Problem) => listed.find((each) => excuses(each, problem));
      const happened = (known: Known) =>
        problems.some((problem) => problem.step === known.step && problem.kind === known.kind);
      // A time depends on the runner, and some focus on timing: those may not happen every run.
      const always = (known: Known) =>
        (known.kind === "shift" || known.kind === "focus") && !known.sometimes;
      const isPaintOnly = (problem: Problem) =>
        problem.kind === "input" && problem.cause === "paint-only";
      const fails = (problem: Problem) =>
        !knownFor(problem) &&
        !isPaintOnly(problem) &&
        (TIMES_FAIL || (problem.kind !== "input" && problem.kind !== "long-task"));
      const missing = listed.filter((each) => !happened(each));
      const named = (known: Known) => `#${known.issue} (${flow} › ${known.step}, ${known.kind})`;
      const failing = problems
        .filter(fails)
        .map((problem) => `${problem.step}: ${problem.kind} ${detailOf(problem)}`);
      const stale = missing
        .filter(always)
        .map((known) => `${named(known)} no longer reproduces: remove this entry`);
      const unseen = missing
        .filter((known) => !always(known))
        .map((known) => `${named(known)} didn't happen in this run`);
      const report = tableOf(flow, meta, steps, problems, knownFor, fails, missing);
      const slowestStep = steps.reduce<StepRecord | null>(
        (best, each) =>
          each.slowestInput === null
            ? best
            : best === null || each.slowestInput.duration > (best.slowestInput?.duration ?? -1)
              ? each
              : best,
        null,
      );
      const slowestInput = slowestStep?.slowestInput
        ? {
            step: slowestStep.name,
            duration: slowestStep.slowestInput.duration,
            inputDelayMs: slowestStep.slowestInput.inputDelayMs,
            processingMs: slowestStep.slowestInput.processingMs,
            presentationDelayMs: slowestStep.slowestInput.presentationDelayMs,
            on: slowestStep.slowestInput.on,
          }
        : null;
      const payload = {
        execution: {
          flow: meta.flow,
          executionId: meta.executionId,
          testId: meta.testId,
          title: meta.title,
          repeatEachIndex: meta.repeatEachIndex,
          retry: meta.retry,
          workerIndex: meta.workerIndex,
        },
        steps,
        problems,
        failing,
        stale,
        unseen,
      };
      await mkdir(meta.runDir, { recursive: true });
      await writeFile(meta.markdownPath, report);
      await writeFile(meta.jsonPath, JSON.stringify(payload, null, 2));
      const wroteTopLevel = await shouldWriteTopLevel(meta.topJsonPath, failing.length > 0);
      if (wroteTopLevel) {
        await mkdir(FEEL_FOLDER, { recursive: true });
        await writeFile(meta.topMarkdownPath, report);
        await writeFile(meta.topJsonPath, JSON.stringify(payload, null, 2));
      }
      await updateFeelIndex(FEEL_FOLDER, meta, {
        executionId: meta.executionId,
        flow: meta.flow,
        testId: meta.testId,
        title: meta.title,
        repeatEachIndex: meta.repeatEachIndex,
        retry: meta.retry,
        workerIndex: meta.workerIndex,
        passed: failing.length === 0 && stale.length === 0,
        failing,
        slowestInput,
        screencast: null,
        hasVideo: false,
        hasFrames: existsSync(meta.framesDir),
      });
      if (options?.attach !== false) {
        try {
          const info = test.info();
          await info.attach(`feel-${flow}.md`, {
            path: meta.markdownPath,
            contentType: "text/markdown",
          });
          await info.attach(`feel-${flow}.json`, {
            path: meta.jsonPath,
            contentType: "application/json",
          });
        } catch {
          // Outside a Playwright test context.
        }
      }
      if (process.env.GITHUB_STEP_SUMMARY)
        await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
      return { failing, stale, unseen, meta, wroteTopLevel, slowestInput };
    },
  };
}

function tableOf(
  flow: string,
  meta: FeelExecutionMeta,
  steps: readonly StepRecord[],
  problems: readonly Problem[],
  knownFor: (problem: Problem) => Known | undefined,
  fails: (problem: Problem) => boolean,
  missing: readonly Known[],
): string {
  const cell = (step: StepRecord) => {
    const shift = step.shifts.reduce((sum, each) => sum + each.value, 0);
    const marks = [
      ...problems
        .filter((problem) => problem.step === step.name)
        .map((problem) => {
          const known = knownFor(problem);
          const mark = known
            ? `known #${known.issue}`
            : problem.kind === "input" && problem.cause === "paint-only"
              ? "paint wait (runner)"
              : fails(problem)
                ? "**fails**"
                : "fails on CI";
          return `${mark}: ${problem.kind} ${detailOf(problem)}`;
        }),
      ...missing
        .filter((known) => known.step === step.name)
        .map((known) => `known #${known.issue}: no ${known.kind} problem this run`),
    ];
    let inputCell = "–";
    if (step.inputMs !== null) {
      const slow = step.slowestInput;
      const split = slow
        ? ` [d ${Math.round(slow.inputDelayMs)} / p ${Math.round(slow.processingMs)}${
            slow.interactionProcessingMs > slow.processingMs + 0.5
              ? ` (interaction ${Math.round(slow.interactionProcessingMs)})`
              : ""
          } / paint ${Math.round(slow.presentationDelayMs)}]`
        : "";
      const dist = step.inputStats
        ? ` (n=${step.inputStats.count}/${step.dispatchedInputs}, p50 ${Math.round(step.inputStats.p50)}, p95 ${Math.round(step.inputStats.p95)})`
        : "";
      inputCell = `${Math.round(step.inputMs)} ms${split}${dist}${step.inputOn ? ` (${step.inputOn})` : ""}`;
    }
    return [
      step.name,
      shift === 0 ? "0" : shift.toFixed(4),
      inputCell,
      step.longTasks.length === 0
        ? "–"
        : `${step.longTasks.length}, longest ${Math.round(Math.max(...step.longTasks))} ms`,
      step.focus ?? "–",
      marks.join("; ") || "ok",
    ].join(" | ");
  };
  return [
    `### Feel: ${flow} (${meta.executionId})`,
    "",
    "Step | Unexpected shift | Input to next paint | Long tasks | Focus | Result",
    "--- | --- | --- | --- | --- | ---",
    ...steps.map(cell),
    "",
    "",
  ].join("\n");
}

async function filmWithStats(
  window: Page,
  folder: string,
): Promise<() => Promise<ScreencastStats>> {
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const session = await window.context().newCDPSession(window);
  const frames: { file: string; at: number }[] = [];
  const ackMs: number[] = [];
  const writing: Promise<void>[] = [];
  session.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = `${String(frames.length).padStart(5, "0")}.jpg`;
    frames.push({ file, at: metadata.timestamp ?? 0 });
    writing.push(writeFile(join(folder, file), Buffer.from(data, "base64")));
    const ackStarted = performance.now();
    // A frame can arrive as the window closes, when there is nothing left to acknowledge.
    void session
      .send("Page.screencastFrameAck", { sessionId })
      .then(() => {
        ackMs.push(performance.now() - ackStarted);
      })
      .catch(() => undefined);
  });
  await session.send("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 });
  return async () => {
    await session.send("Page.stopScreencast").catch((error: unknown) => {
      console.warn(`The film of ${folder} may stop short: ${String(error)}`);
    });
    await session.detach().catch((error: unknown) => {
      console.warn(`The film of ${folder} wasn't let go: ${String(error)}`);
    });
    await Promise.all(writing);
    // Each frame stays on screen until the next was painted: ffmpeg's concat list keeps that time.
    const gapsMs: number[] = [];
    const list = frames.flatMap((frame, index) => {
      const next = frames[index + 1];
      if (next && frame.at > 0 && next.at >= frame.at) {
        gapsMs.push((next.at - frame.at) * 1000);
      }
      return [
        `file '${frame.file}'`,
        `duration ${next ? Math.max(next.at - frame.at, 0.001) : 0.5}`,
      ];
    });
    const last = frames.at(-1);
    if (last) list.push(`file '${last.file}'`);
    await writeFile(join(folder, "frames.txt"), `${list.join("\n")}\n`);
    return {
      frames: frames.length,
      maxGapMs: gapsMs.length ? Math.round(Math.max(...gapsMs) * 10) / 10 : 0,
      p95GapMs: gapsMs.length ? quantile(gapsMs, 0.95) : 0,
      ackMaxMs: ackMs.length ? Math.round(Math.max(...ackMs) * 10) / 10 : 0,
    };
  };
}

export async function film(window: Page, folder: string): Promise<() => Promise<void>> {
  const stop = await filmWithStats(window, folder);
  return async () => {
    await stop();
  };
}

async function encodeVideo(folder: string, video: string): Promise<boolean> {
  const made = await new Promise<boolean>((resolve) => {
    const ffmpeg = spawn(
      "ffmpeg",
      [
        ["-y", "-loglevel", "error"],
        ["-f", "concat", "-safe", "0", "-i", "frames.txt"],
        // H.264 needs even sides; the window's may be odd.
        ["-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2"],
        ["-fps_mode", "vfr", "-pix_fmt", "yuv420p", video],
      ].flat(),
      { cwd: folder, stdio: "ignore" },
    );
    let missing = false;
    ffmpeg.on("error", (error) => {
      missing = true;
      console.warn(`No video of ${video}, its frames are in ${folder}: ${error.message}`);
      resolve(false);
    });
    ffmpeg.on("close", (code) => {
      if (code !== 0 && !missing) console.warn(`ffmpeg stopped with ${code} making ${video}`);
      resolve(code === 0);
    });
  });
  if (made) await rm(folder, { recursive: true, force: true });
  return made;
}

export async function encode(folder: string, video: string): Promise<void> {
  await encodeVideo(folder, video);
}

export interface FeelRun {
  app: ElectronApplication;
  window: Page;
  feel: Feel;
  flow: string;
  meta: FeelExecutionMeta;
  stopFilming(): Promise<ScreencastStats>;
}

export async function startFeel(
  dataDir: string,
  flow: string,
  options: LaunchOptions = {},
): Promise<FeelRun> {
  const meta = resolveFeelExecution(FEEL_FOLDER, flow, currentExecutionContext());
  await mkdir(meta.runDir, { recursive: true });
  const { app, window } = await launchApp(dataDir, options);
  const stopFilming = await filmWithStats(window, meta.framesDir);
  return { app, window, feel: await feelOf(window, flow, meta), flow, meta, stopFilming };
}

export async function endFeel({ app, feel, meta, stopFilming }: FeelRun): Promise<void> {
  const { failing, stale, unseen, wroteTopLevel, slowestInput } = await feel.finish({
    attach: false,
  });
  if (unseen.length > 0) {
    await writeFile(meta.unseenPath, `${unseen.join("\n")}\n`);
    if (wroteTopLevel) await writeFile(meta.topUnseenPath, `${unseen.join("\n")}\n`);
  }
  const screencast = await stopFilming();
  await app.close();
  const hasVideo = await encodeVideo(meta.framesDir, meta.videoPath);
  const hasFrames = !hasVideo && existsSync(meta.framesDir);
  if (hasVideo && wroteTopLevel) {
    await copyFile(meta.videoPath, meta.topVideoPath);
  }
  try {
    const saved = JSON.parse(await readFile(meta.jsonPath, "utf8")) as Record<string, unknown>;
    saved.screencast = screencast;
    saved.media = {
      videoPath: hasVideo ? meta.videoPath : null,
      framesDir: hasFrames ? meta.framesDir : null,
    };
    const body = JSON.stringify(saved, null, 2);
    await writeFile(meta.jsonPath, body);
    if (wroteTopLevel) await writeFile(meta.topJsonPath, body);
  } catch {
    // Report file already written above.
  }
  try {
    const info = test.info();
    await info.attach(`feel-${meta.flow}.md`, {
      path: meta.markdownPath,
      contentType: "text/markdown",
    });
    await info.attach(`feel-${meta.flow}.json`, {
      path: meta.jsonPath,
      contentType: "application/json",
    });
  } catch {
    // Outside a Playwright test context.
  }
  await updateFeelIndex(FEEL_FOLDER, meta, {
    executionId: meta.executionId,
    flow: meta.flow,
    testId: meta.testId,
    title: meta.title,
    repeatEachIndex: meta.repeatEachIndex,
    retry: meta.retry,
    workerIndex: meta.workerIndex,
    passed: failing.length === 0 && stale.length === 0,
    failing,
    slowestInput,
    screencast,
    hasVideo,
    hasFrames,
  });
  expect(
    failing,
    "Fix what the feel check found, or file it and list it in KNOWN (e2e/feel.ts)",
  ).toEqual([]);
  expect(stale, "Take these out of KNOWN (e2e/feel.ts)").toEqual([]);
}
