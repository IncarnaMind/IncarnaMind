import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  dismissChatSetup,
  launchApp,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setWindowSize,
  stopMeeting,
} from "./app";
import { configureLocalMeetings, installScriptedCapture } from "./stress/meetings/harness";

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

async function pushOneTurn(
  app: Awaited<ReturnType<typeof launchApp>>["app"],
  side: "me" | "them",
): Promise<void> {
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

async function measureArrivingLine(
  app: Awaited<ReturnType<typeof launchApp>>["app"],
  window: Awaited<ReturnType<typeof launchApp>>["window"],
  sheet: ReturnType<Awaited<ReturnType<typeof launchApp>>["window"]["getByTestId"]>,
  targetCount: number,
  side: "me" | "them",
) {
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

// protects=appending a live Transcript line at 600 turns recalculates O(1) elements instead of restyling the entire .mind-tab-sheet subtree, and Find/scroll-to-newest still work across all 600 turns (#4240); fails_when=a :has() rule on .mind-tab-sheet or another Transcript ancestor invalidates all turns on append, or the elements restyled or the layout objects made dirty per arriving line grow with the turn count; no_claim=real local ASR speed, non-Transcript editor typing speed, or the milliseconds, which are recorded and not judged.
test("live Transcript style and layout per arriving line stays O(1) from 100 to 600 turns", async () => {
  test.setTimeout(180_000);
  const dataDir = await mkdtemp(join(tmpdir(), "transcript-style-recalc-"));
  const meLines = Array.from(
    { length: 350 },
    (_, i) =>
      `Speaker one turn ${i + 1} discussing Rotterdam cold chain logistics, solar roof savings, and quarterly compliance targets.`,
  );
  const theirLines = Array.from(
    { length: 350 },
    (_, i) =>
      `Speaker two turn ${i + 1} confirming operating margin improvements, warehouse capacity schedules, and board signoff timelines.`,
  );
  let app: Awaited<ReturnType<typeof launchApp>>["app"] | null = null;
  try {
    const launched = await launchApp(dataDir, {
      transcriber: { lines: meLines, theirLines },
    });
    app = launched.app;
    const { window } = launched;
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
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
    const pushTo = async (n: number) => {
      while (count < n) {
        const side = count % 2 === 0 ? "me" : "them";
        await pushOneTurn(app as NonNullable<typeof app>, side);
        count++;
        if (count % 25 === 0 || count === n) {
          await expect
            .poll(async () => sheet.getByTestId("transcript-line").count(), { timeout: 30_000 })
            .toBe(count);
        }
      }
    };

    type CheckpointMetrics = Awaited<ReturnType<typeof measureArrivingLine>>;
    const at: Record<number, CheckpointMetrics> = {};
    for (const checkpoint of [100, 300, 600]) {
      await pushTo(checkpoint);
      await window.evaluate(
        () =>
          new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      const samples: CheckpointMetrics[] = [];
      for (let s = 0; s < 3; s++) {
        const side = count % 2 === 0 ? "me" : "them";
        count++;
        samples.push(await measureArrivingLine(app, window, sheet, count, side));
      }
      at[checkpoint] = {
        styleMs: median(samples.map((s) => s.styleMs)),
        layoutMs: median(samples.map((s) => s.layoutMs)),
        totalMs: median(samples.map((s) => s.totalMs)),
        styleElements: median(samples.map((s) => s.styleElements)),
        layoutDirtyObjects: median(samples.map((s) => s.layoutDirtyObjects)),
        hasInvalidatedNodes: samples.flatMap((s) => s.hasInvalidatedNodes),
      };
    }

    const m100 = at[100] as CheckpointMetrics;
    const m300 = at[300] as CheckpointMetrics;
    const m600 = at[600] as CheckpointMetrics;

    // Zero ancestor :has() / .mind-tab-sheet subtree invalidations on arriving live lines.
    expect(m100.hasInvalidatedNodes).toEqual([]);
    expect(m300.hasInvalidatedNodes).toEqual([]);
    expect(m600.hasInvalidatedNodes).toEqual([]);

    // Element count and dirty layout objects stay O(1) across 100, 300, and 600 turns (not 6k -> 19k -> 39k).
    expect(m600.styleElements).toBeLessThan(1000);
    expect(m600.styleElements).toBeLessThanOrEqual(Math.max(m100.styleElements * 2, 300));
    expect(m600.layoutDirtyObjects).toBeLessThan(500);
    expect(m600.layoutDirtyObjects).toBeLessThanOrEqual(Math.max(m100.layoutDirtyObjects * 2, 200));

    // On GitHub's Linux runners the layout time of one arriving line grows with the turns (about
    // 0.1 ms each) while the counts above stay flat, on every build since ddcfa4159 (#1741): it is
    // recorded here, not judged.
    test.info().annotations.push({
      type: "style+layout ms per arriving line",
      description: `100 turns ${m100.totalMs}, 300 turns ${m300.totalMs}, 600 turns ${m600.totalMs}`,
    });

    // Verify full-Transcript Find (CSS Custom Highlights) and scroll-to-newest still work at 600 turns.
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-find"));
    const findBar = sheet.getByTestId("transcript-find-bar");
    const findInput = findBar.getByTestId("transcript-find-field");
    await findInput.fill("turn 1 discussing");
    await expect(findBar.getByTestId("transcript-find-count")).toContainText("1 of 1");
    await expect
      .poll(() =>
        window.evaluate(
          () => globalThis.CSS?.highlights?.get("transcript-find-current")?.size ?? 0,
        ),
      )
      .toBe(1);
    await findInput.fill("turn 300 confirming");
    await expect(findBar.getByTestId("transcript-find-count")).toContainText("1 of 1");
    await expect
      .poll(() =>
        window.evaluate(
          () => globalThis.CSS?.highlights?.get("transcript-find-current")?.size ?? 0,
        ),
      )
      .toBe(1);
    await window.keyboard.press("Escape");

    // Scroll to the top and confirm jump-to-newest brings the newest line back into view.
    const scroller = sheet.getByTestId("viewer-transcript");
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    const follow = sheet.getByTestId("transcript-follow");
    await expect(follow).toBeVisible();
    await pointAndClick(window, follow);
    await expect(follow).toBeHidden();
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    await stopMeeting(window);
    await expect
      .poll(async () =>
        window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listMeetings()).find((m) => m.id === id)?.transcript?.state ?? null;
        }, meetingId),
      )
      .toBe("saved");
  } finally {
    await app?.close().catch(() => undefined);
    await removeDataFolder(dataDir);
  }
});
