import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import type { CoreBridge } from "../../../src/core/api";
import {
  dismissChatSetup,
  launchApp,
  openMeetingSheet,
  type RunningApp,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "../../app";
import { configureLocalMeetings, installScriptedCapture } from "./harness";

const SAMPLE_RATE = 16_000;

function toneArray(durationMs: number, hertz: number, level: number): number[] {
  const count = Math.round((durationMs * SAMPLE_RATE) / 1000);
  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    out[i] = Math.round(Math.sin((2 * Math.PI * hertz * i) / SAMPLE_RATE) * level);
  }
  return out;
}

const ME_BURST = toneArray(200, 440, 6000);
const THEM_BURST = toneArray(200, 660, 3000);
const SILENCE = new Array<number>(Math.round((200 * SAMPLE_RATE) / 1000)).fill(0);

async function pushOneTurn(app: RunningApp["app"], side: "me" | "them"): Promise<void> {
  // 400 ms speech + 1000 ms silence (> 300 ms track alignment delay + 500 ms VAD quiet window).
  await app.evaluate(
    (_electron, { side: s, me, them, silence }) => {
      const driver = (
        globalThis as unknown as {
          stressAudio: {
            setMode(m: "realtime" | "manual"): void;
            pushChunk(mic: number[], sys: number[], advanceMs: number): void;
          };
        }
      ).stressAudio;
      driver.setMode("manual");
      const active = s === "me" ? me : them;
      for (let i = 0; i < 2; i++) {
        driver.pushChunk(s === "me" ? active : silence, s === "them" ? active : silence, 200);
      }
      for (let i = 0; i < 5; i++) {
        driver.pushChunk(silence, silence, 200);
      }
    },
    { side, me: ME_BURST, them: THEM_BURST, silence: SILENCE },
  );
}

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  args?: Record<string, unknown>;
}

export interface ArrivingLine {
  styleMs: number;
  layoutMs: number;
  totalMs: number;
  styleElements: number;
  layoutDirtyObjects: number;
  hasInvalidatedNodes: string[];
}

async function measureArrivingLine(
  { app, window }: RunningApp,
  sheet: Locator,
  targetCount: number,
  side: "me" | "them",
): Promise<ArrivingLine> {
  const cdp = await window.context().newCDPSession(window);
  const events: TraceEvent[] = [];
  cdp.on("Tracing.dataCollected", (params) => {
    for (const ev of params.value as unknown as TraceEvent[]) events.push(ev);
  });
  const done = new Promise<void>((resolve) => {
    cdp.once("Tracing.tracingComplete", () => resolve());
  });
  await cdp.send("Tracing.start", {
    traceConfig: {
      recordMode: "recordUntilFull",
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.invalidationTracking",
      ],
    },
    transferMode: "ReportEvents",
  });

  await pushOneTurn(app, side);
  await expect
    .poll(async () => sheet.getByTestId("transcript-line").count(), { timeout: 15_000 })
    .toBe(targetCount);
  await window.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
  await cdp.send("Tracing.end");
  await done;
  await cdp.detach();

  const completed: Array<{ name: string; durUs: number; args: Record<string, unknown> }> = [];
  const openStack = new Map<string, TraceEvent[]>();
  for (const e of events) {
    if (e.ph === "X") {
      completed.push({ name: e.name, durUs: e.dur ?? 0, args: e.args ?? {} });
    } else if (e.ph === "B") {
      const list = openStack.get(e.name) ?? [];
      list.push(e);
      openStack.set(e.name, list);
    } else if (e.ph === "E") {
      const start = openStack.get(e.name)?.pop();
      if (start) {
        completed.push({
          name: e.name,
          durUs: e.ts - start.ts,
          args: { ...(start.args ?? {}), ...(e.args ?? {}) },
        });
      }
    }
  }

  const styleEvents = completed.filter(
    (e) => e.name === "UpdateLayoutTree" || e.name === "RecalculateStyles",
  );
  const layoutEvents = completed.filter((e) => e.name === "Layout");
  const styleMs = styleEvents.reduce((sum, e) => sum + e.durUs / 1000, 0);
  const styleElements = styleEvents.reduce(
    (sum, e) =>
      sum +
      Number(
        e.args.elementCount ??
          (e.args.endData as { elementCount?: number } | undefined)?.elementCount ??
          0,
      ),
    0,
  );
  const layoutMs = layoutEvents.reduce((sum, e) => sum + e.durUs / 1000, 0);
  const layoutDirtyObjects = layoutEvents.reduce(
    (sum, e) =>
      sum + Number((e.args.beginData as { dirtyObjects?: number } | undefined)?.dirtyObjects ?? 0),
    0,
  );
  const hasInvalidatedNodes = events
    .filter((e) => e.name === "StyleRecalcInvalidationTracking")
    .map(
      (e) => e.args?.data as { reason?: string; nodeName?: string; subtree?: boolean } | undefined,
    )
    .filter(
      (d) =>
        d?.reason === "Affected by :has()" ||
        (d?.subtree === true && (d?.nodeName ?? "").includes("mind-tab-sheet")),
    )
    .map((d) => `${d?.reason}:${d?.nodeName}`);

  return {
    styleMs: +styleMs.toFixed(2),
    layoutMs: +layoutMs.toFixed(2),
    totalMs: +(styleMs + layoutMs).toFixed(2),
    styleElements,
    layoutDirtyObjects,
    hasInvalidatedNodes,
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export interface FrameGaps {
  frames: number;
  droppedFrames: number;
  maxFrameMs: number;
}

/** The gaps between animation frames while `run` goes on: a frame later than 32 ms is dropped. */
export async function frameGaps(window: Page, run: () => Promise<void>): Promise<FrameGaps> {
  await window.evaluate(() => {
    const probe = { deltas: [] as number[], last: performance.now(), running: true };
    (globalThis as unknown as { __frameGaps: typeof probe }).__frameGaps = probe;
    const tick = (now: number) => {
      if (!probe.running) return;
      probe.deltas.push(now - probe.last);
      probe.last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await run();
  const deltas = await window.evaluate(async () => {
    const probe = (globalThis as unknown as { __frameGaps: { deltas: number[]; running: boolean } })
      .__frameGaps;
    // The frame after the last step is the one that lays it out: it counts too.
    for (let frame = 0; frame < 2; frame++) await new Promise((r) => requestAnimationFrame(r));
    probe.running = false;
    return probe.deltas;
  });
  return {
    frames: deltas.length,
    droppedFrames: deltas.filter((d) => d > 32).length,
    maxFrameMs: Number(Math.max(0, ...deltas).toFixed(1)),
  };
}

/** Scrolls the sheet's Transcript from its newest line to its first and back, a step a frame. */
export async function scrollThroughTranscript(sheet: Locator): Promise<void> {
  await sheet.getByTestId("viewer-transcript").evaluate(async (scroller) => {
    const range = scroller.scrollHeight - scroller.clientHeight;
    const steps = 90;
    for (let i = 0; i <= steps * 2; i++) {
      const along = i <= steps ? i / steps : (steps * 2 - i) / steps;
      scroller.scrollTop = range * (1 - along);
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
}

export interface LiveTranscript extends RunningApp {
  dataDir: string;
  meetingId: string;
  sheet: Locator;
  /** Lets turns arrive until the live Transcript has `count` of them. */
  growTo(count: number): Promise<void>;
  /** Lets one more turn arrive. */
  arrive(): Promise<void>;
  /** Grows to `count` turns, then the median of three more arriving lines. */
  measureAt(count: number): Promise<ArrivingLine>;
  /** Stops the app and removes its data folder. */
  close(): Promise<void>;
}

export interface LiveTranscriptOptions {
  /** The words of each side's nth turn, from 1; the scripted English turns when absent. */
  turns?: { mine(n: number): string; theirs(n: number): string };
  /** The language of the interface; English when absent. */
  language?: "en" | "zh-CN";
}

/**
 * A scripted meeting that records with its sheet open, to which `growTo` adds turns one at a time
 * from the scripted capture (no speech model, no AI), for up to `maxTurns` turns.
 */
export async function openLiveTranscript(
  maxTurns: number,
  { turns, language }: LiveTranscriptOptions = {},
): Promise<LiveTranscript> {
  const dataDir = await mkdtemp(join(tmpdir(), "transcript-style-recalc-"));
  const sideLines = Math.ceil(maxTurns / 2) + 5;
  const mine =
    turns?.mine ??
    ((n: number) =>
      `Speaker one turn ${n} discussing Rotterdam cold chain logistics, solar roof savings, and quarterly compliance targets.`);
  const theirs =
    turns?.theirs ??
    ((n: number) =>
      `Speaker two turn ${n} confirming operating margin improvements, warehouse capacity schedules, and board signoff timelines.`);
  const running = await launchApp(dataDir, {
    transcriber: {
      lines: Array.from({ length: sideLines }, (_, i) => mine(i + 1)),
      theirLines: Array.from({ length: sideLines }, (_, i) => theirs(i + 1)),
    },
  });
  const { app, window } = running;
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    if (language) await setLanguage(window, language);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);
    await app.evaluate(() => {
      (
        globalThis as unknown as {
          stressAudio: { setMode(m: "realtime" | "manual"): void };
        }
      ).stressAudio.setMode("manual");
    });
    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    const sheet = await openMeetingSheet(window);

    let count = 0;
    const growTo = async (n: number) => {
      while (count < n) {
        await pushOneTurn(app, count % 2 === 0 ? "me" : "them");
        count++;
        if (count % 25 === 0 || count === n) {
          await expect
            .poll(async () => sheet.getByTestId("transcript-line").count(), { timeout: 30_000 })
            .toBe(count);
        }
      }
    };
    const arrive = () => growTo(count + 1);
    const measureAt = async (n: number): Promise<ArrivingLine> => {
      await growTo(n);
      await window.evaluate(
        () =>
          new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      const samples: ArrivingLine[] = [];
      for (let s = 0; s < 3; s++) {
        const side = count % 2 === 0 ? "me" : "them";
        count++;
        samples.push(await measureArrivingLine(running, sheet, count, side));
      }
      return {
        styleMs: median(samples.map((s) => s.styleMs)),
        layoutMs: median(samples.map((s) => s.layoutMs)),
        totalMs: median(samples.map((s) => s.totalMs)),
        styleElements: median(samples.map((s) => s.styleElements)),
        layoutDirtyObjects: median(samples.map((s) => s.layoutDirtyObjects)),
        hasInvalidatedNodes: samples.flatMap((s) => s.hasInvalidatedNodes),
      };
    };
    const close = async () => {
      await app.close().catch(() => undefined);
      await removeDataFolder(dataDir);
    };
    return { ...running, dataDir, meetingId, sheet, growTo, arrive, measureAt, close };
  } catch (error) {
    await app.close().catch(() => undefined);
    await removeDataFolder(dataDir);
    throw error;
  }
}
