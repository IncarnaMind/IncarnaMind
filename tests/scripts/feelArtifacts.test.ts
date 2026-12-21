import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  interactionProcessingMsOf,
  overlappingLongTasks,
  resolveFeelExecution,
  shouldWriteTopLevel,
  splitInputTiming,
  summarizeInputEvents,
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
});
