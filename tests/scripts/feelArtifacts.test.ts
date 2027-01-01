import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  classifyInputWait,
  interactionProcessingMsOf,
  overlappingLongTasks,
  resolveFeelExecution,
  shouldWriteTopLevel,
  splitInputTiming,
  summarizeInputEvents,
  unexpectedShiftsForStep,
  updateFeelIndex,
} from "../../e2e/feelArtifacts";

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "incarnamind-feel-artifacts-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("feelArtifacts", () => {
  test("gives each repeat, retry, worker, and test a unique artifact directory and paths", () => {
    const base = "/tmp/feel";
    const r0 = resolveFeelExecution(base, "first-open", {
      testId: "feelMinds.spec.ts-first-open",
      title: "first open",
      repeatEachIndex: 0,
      retry: 0,
      workerIndex: 0,
    });
    const r1 = resolveFeelExecution(base, "first-open", {
      testId: "feelMinds.spec.ts-first-open",
      title: "first open",
      repeatEachIndex: 1,
      retry: 0,
      workerIndex: 0,
    });
    const retry1 = resolveFeelExecution(base, "first-open", {
      testId: "feelMinds.spec.ts-first-open",
      title: "first open",
      repeatEachIndex: 0,
      retry: 1,
      workerIndex: 0,
    });

    expect(new Set([r0.runDir, r1.runDir, retry1.runDir]).size).toBe(3);
    expect(new Set([r0.jsonPath, r1.jsonPath, retry1.jsonPath]).size).toBe(3);
    expect(new Set([r0.markdownPath, r1.markdownPath, retry1.markdownPath]).size).toBe(3);
    expect(new Set([r0.framesDir, r1.framesDir, retry1.framesDir]).size).toBe(3);
    expect(new Set([r0.videoPath, r1.videoPath, retry1.videoPath]).size).toBe(3);
  });

  test("preserves a failing 1,552 ms repeat separately from a later passing 448 ms repeat", async () => {
    const base = makeTempDir();
    const failMeta = resolveFeelExecution(base, "first-open", {
      testId: "feelMinds-first-open",
      title: "first open",
      repeatEachIndex: 0,
      retry: 0,
      workerIndex: 0,
    });
    const passMeta = resolveFeelExecution(base, "first-open", {
      testId: "feelMinds-first-open",
      title: "first open",
      repeatEachIndex: 1,
      retry: 0,
      workerIndex: 0,
    });

    await mkdir(failMeta.runDir, { recursive: true });
    await mkdir(passMeta.runDir, { recursive: true });

    const failPayload = {
      failing: [
        "ask a Question: input 1552 ms to next paint (delay 12 ms, processing 20 ms, paint 1520 ms; keydown on textarea[data-testid=note-ask-input])",
      ],
      problems: [{ kind: "input", step: "ask a Question", ms: 1552 }],
    };
    const passPayload = { failing: [], problems: [] };

    await writeFile(failMeta.jsonPath, JSON.stringify(failPayload));
    expect(await shouldWriteTopLevel(failMeta.topJsonPath, true)).toBe(true);
    await writeFile(failMeta.topJsonPath, JSON.stringify(failPayload));
    await updateFeelIndex(base, failMeta, {
      executionId: failMeta.executionId,
      flow: "first-open",
      testId: failMeta.testId,
      title: failMeta.title,
      repeatEachIndex: 0,
      retry: 0,
      workerIndex: 0,
      passed: false,
      failing: failPayload.failing,
      slowestInput: {
        step: "ask a Question",
        duration: 1552,
        inputDelayMs: 12,
        processingMs: 20,
        presentationDelayMs: 1520,
        on: "keydown on textarea[data-testid=note-ask-input]",
      },
      screencast: { frames: 20, maxGapMs: 1510, p95GapMs: 120, ackMaxMs: 4 },
      hasVideo: true,
      hasFrames: false,
    });

    // Later passing repeat writes its own directory and index entry, never overwriting the failing top-level file.
    await writeFile(passMeta.jsonPath, JSON.stringify(passPayload));
    expect(await shouldWriteTopLevel(passMeta.topJsonPath, false)).toBe(false);
    await updateFeelIndex(base, passMeta, {
      executionId: passMeta.executionId,
      flow: "first-open",
      testId: passMeta.testId,
      title: passMeta.title,
      repeatEachIndex: 1,
      retry: 0,
      workerIndex: 0,
      passed: true,
      failing: [],
      slowestInput: {
        step: "ask a Question",
        duration: 448,
        inputDelayMs: 4,
        processingMs: 12,
        presentationDelayMs: 432,
        on: "keydown on textarea[data-testid=note-ask-input]",
      },
      screencast: { frames: 24, maxGapMs: 420, p95GapMs: 60, ackMaxMs: 3 },
      hasVideo: true,
      hasFrames: false,
    });

    const top = JSON.parse(await readFile(failMeta.topJsonPath, "utf8")) as {
      failing: string[];
    };
    expect(top.failing).toEqual(failPayload.failing);

    const index = JSON.parse(await readFile(failMeta.indexPath, "utf8")) as {
      flow: string;
      executions: {
        repeatEachIndex: number;
        passed: boolean;
        slowestInput: { duration: number };
        jsonPath: string;
        videoPath: string;
      }[];
    };
    expect(index.executions).toHaveLength(2);
    expect(index.executions[0]).toMatchObject({
      repeatEachIndex: 0,
      passed: false,
      slowestInput: { duration: 1552 },
    });
    expect(index.executions[1]).toMatchObject({
      repeatEachIndex: 1,
      passed: true,
      slowestInput: { duration: 448 },
    });
    expect(index.executions[0]?.jsonPath).not.toBe(index.executions[1]?.jsonPath);
    expect(index.executions[0]?.videoPath).not.toBe(index.executions[1]?.videoPath);
  });

  test("splits Event Timing into queued delay, JS processing, and paint wait, and computes distributions", () => {
    // Paint-bound input: 8 ms queue delay, 14 ms JS processing, 490 ms waiting for next paint.
    expect(splitInputTiming(1000, 1008, 1022, 512)).toEqual({
      inputDelayMs: 8,
      processingMs: 14,
      presentationDelayMs: 490,
    });
    // Processing-bound input: 2 ms queue delay, 510 ms JS handler, 8 ms paint.
    expect(splitInputTiming(2000, 2002, 2512, 520)).toEqual({
      inputDelayMs: 2,
      processingMs: 510,
      presentationDelayMs: 8,
    });

    const dist = summarizeInputEvents([
      {
        at: 100,
        duration: 24,
        inputDelayMs: 2,
        processingMs: 6,
        presentationDelayMs: 16,
        interactionId: 1,
        on: "keydown on textarea",
      },
      {
        at: 200,
        duration: 32,
        inputDelayMs: 4,
        processingMs: 8,
        presentationDelayMs: 20,
        interactionId: 2,
        on: "keydown on textarea",
      },
      {
        at: 300,
        duration: 512,
        inputDelayMs: 8,
        processingMs: 14,
        presentationDelayMs: 490,
        interactionId: 3,
        on: "keydown on textarea",
      },
    ]);
    expect(dist).toEqual({
      count: 3,
      p50: 32,
      p95: 512,
      max: 512,
      inputDelayP50: 4,
      inputDelayP95: 8,
      inputDelayMax: 8,
      processingP50: 8,
      processingP95: 14,
      processingMax: 14,
      presentationP50: 20,
      presentationP95: 490,
      presentationMax: 490,
    });
    expect(summarizeInputEvents([])).toBeNull();
  });

  test("matches only long tasks overlapping an input window", () => {
    const overlapping = overlappingLongTasks({ at: 1000, duration: 512 }, [
      { at: 800, duration: 100, name: "self", attribution: [] },
      { at: 990, duration: 60, name: "self", attribution: [] },
      { at: 1100, duration: 55, name: "self", attribution: [] },
      { at: 1600, duration: 80, name: "self", attribution: [] },
    ]);
    expect(overlapping.map((task) => task.at)).toEqual([990, 1100]);
  });

  test("sums JS processing across events sharing an interactionId (pointerdown + click)", () => {
    const pointerdown = {
      at: 1000,
      duration: 576,
      inputDelayMs: 0.5,
      processingMs: 0.5,
      presentationDelayMs: 575,
      interactionId: 42,
      on: "pointerdown on button[data-testid=citation-chip]",
    };
    const events = [
      pointerdown,
      {
        at: 1010,
        duration: 560,
        inputDelayMs: 0.3,
        processingMs: 230.2,
        presentationDelayMs: 329.5,
        interactionId: 42,
        on: "click on button[data-testid=citation-chip]",
      },
      {
        at: 1700,
        duration: 40,
        inputDelayMs: 0.4,
        processingMs: 5,
        presentationDelayMs: 34.6,
        interactionId: 43,
        on: "keydown on textarea[data-testid=note-ask-input]",
      },
    ];
    expect(interactionProcessingMsOf(pointerdown, events)).toBe(230.7);
  });

  test("tells a runner compositor paint wait apart from the app's own main-thread time", () => {
    // Pure paint wait (e.g. macOS VM virtual display stall): 1 ms delay, 0 ms JS, 0 long tasks.
    expect(
      classifyInputWait({
        duration: 536,
        inputDelayMs: 1,
        processingMs: 0,
        interactionProcessingMs: 0,
        presentationDelayMs: 535,
        overlappingLongTasks: [],
      }),
    ).toBe("paint-only");

    // macOS VM paint wait on ⌘K in Chinese: 7 ms delay, 2 ms handler, 74 ms interaction, 856 ms paint.
    expect(
      classifyInputWait({
        duration: 864,
        inputDelayMs: 7,
        processingMs: 2,
        interactionProcessingMs: 74,
        presentationDelayMs: 856,
        overlappingLongTasks: [
          { at: 1005, duration: 60, name: "self", attribution: [] },
          { at: 1120, duration: 55, name: "self", attribution: [] },
        ],
      }),
    ).toBe("paint-only");

    // macOS VM paint wait on keyup after ⌘K: 45 ms delay, 0 ms handler, 19 ms interaction, 491 ms paint (91.6%).
    expect(
      classifyInputWait({
        duration: 536,
        inputDelayMs: 45,
        processingMs: 0,
        interactionProcessingMs: 19,
        presentationDelayMs: 491,
        overlappingLongTasks: [],
      }),
    ).toBe("paint-only");

    // macOS VM paint wait on Citation click with several short ticks: 1 ms delay, 61 ms interaction, 663 ms paint.
    expect(
      classifyInputWait({
        duration: 664,
        inputDelayMs: 1,
        processingMs: 0,
        interactionProcessingMs: 61,
        presentationDelayMs: 663,
        overlappingLongTasks: [
          { at: 1005, duration: 70, name: "self", attribution: [] },
          { at: 1120, duration: 65, name: "self", attribution: [] },
          { at: 1240, duration: 60, name: "self", attribution: [] },
          { at: 1360, duration: 65, name: "self", attribution: [] },
        ],
      }),
    ).toBe("paint-only");

    // Slow click handler on the same interactionId: app-bound even if pointerdown had 0 ms processing.
    expect(
      classifyInputWait({
        duration: 576,
        inputDelayMs: 0.5,
        processingMs: 0.5,
        interactionProcessingMs: 230.7,
        presentationDelayMs: 345,
        overlappingLongTasks: [],
      }),
    ).toBe("app");

    // Heavy overlapping main-thread long task (e.g. React render / layout freeze): app-bound.
    expect(
      classifyInputWait({
        duration: 540,
        inputDelayMs: 1,
        processingMs: 1,
        interactionProcessingMs: 2,
        presentationDelayMs: 538,
        overlappingLongTasks: [{ at: 1005, duration: 380, name: "self", attribution: [] }],
      }),
    ).toBe("app");

    // Queued behind main-thread work: app-bound.
    expect(
      classifyInputWait({
        duration: 540,
        inputDelayMs: 120,
        processingMs: 1,
        interactionProcessingMs: 2,
        presentationDelayMs: 419,
        overlappingLongTasks: [],
      }),
    ).toBe("app");
  });

  test("records recent-input shifts outside actedOn while ignoring shifts inside actedOn", () => {
    const entries = [
      // Wrapping inside mind-editor during typing: inside actedOn -> ignored.
      {
        at: 100,
        value: 0.02,
        hadRecentInput: true,
        sources: [{ name: "mind-editor", within: ["mind-editor", "mind-scroller"] }],
      },
      // A sibling bar or the editor box itself pushed during typing: outside actedOn -> reported.
      {
        at: 150,
        value: 0.05,
        hadRecentInput: true,
        sources: [
          { name: "mind-editor", within: ["mind-editor", "mind-scroller"] },
          { name: "note-check", within: ["tab-group"] },
        ],
      },
      // The editor container itself pushed down by a header/banner: not strictly inside mind-editor -> reported.
      {
        at: 200,
        value: 0.03,
        hadRecentInput: true,
        sources: [{ name: "mind-editor", within: ["mind-scroller"] }],
      },
      // Without recent input, always reported unless excused by `moves`.
      {
        at: 800,
        value: 0.04,
        hadRecentInput: false,
        sources: [{ name: "sidebar", within: ["app-shell"] }],
      },
    ];

    expect(unexpectedShiftsForStep(entries)).toEqual([{ value: 0.04, moved: ["sidebar"] }]);
    expect(unexpectedShiftsForStep(entries, { actedOn: "mind-editor" })).toEqual([
      { value: 0.04, moved: ["sidebar"] },
      { value: 0.05, moved: ["note-check"], hadRecentInput: true },
      { value: 0.03, moved: ["mind-editor"], hadRecentInput: true },
    ]);
  });

  test("excuses one multi-element transition window in moves while still flagging later or unrelated shifts", () => {
    const entries = [
      {
        at: 600,
        value: 0.38,
        hadRecentInput: false,
        sources: [
          { name: "tab-group", within: [] },
          { name: "mind-pane", within: ["tab-group"] },
        ],
      },
      {
        at: 616,
        value: 0.03,
        hadRecentInput: false,
        sources: [{ name: "citation-card", within: [] }],
      },
      // A second jump >100 ms later still fails even if it names allowed elements.
      {
        at: 850,
        value: 0.02,
        hadRecentInput: false,
        sources: [{ name: "mind-pane", within: ["tab-group"] }],
      },
      // An unlisted element inside the same window still fails.
      {
        at: 620,
        value: 0.01,
        hadRecentInput: false,
        sources: [{ name: "sidebar", within: [] }],
      },
    ];

    expect(
      unexpectedShiftsForStep(entries, { moves: ["tab-group", "mind-pane", "citation-card"] }),
    ).toEqual([
      { value: 0.02, moved: ["mind-pane"] },
      { value: 0.01, moved: ["sidebar"] },
    ]);
  });
});
