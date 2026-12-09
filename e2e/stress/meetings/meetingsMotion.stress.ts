import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../../src/core/api";
import {
  dismissChatSetup,
  firstTranscriptLine,
  launchApp,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setWindowSize,
  stopMeeting,
} from "../../app";
import { assertNoBuiltInChatModel, createStressFolder, REPO_ROOT } from "./harness";

const METRICS_DIR = join(REPO_ROOT, "eval/results/stress-meetings-metrics");

interface AnimationRecord {
  target: string;
  animationName: string;
  duration: number | string;
  easing: string;
  properties: string[];
  playState: string;
}

interface MomentMeasurement {
  moment: string;
  scale: "small" | "stress";
  reducedMotion: boolean;
  frameCount: number;
  droppedFrames: number;
  maxFrameMs: number;
  p95FrameMs: number;
  animations: AnimationRecord[];
  layoutPropsAnimated: string[];
}

const LAYOUT_PROPS = new Set([
  "width",
  "height",
  "top",
  "left",
  "right",
  "bottom",
  "margin",
  "padding",
]);

async function measureMoment(
  window: Page,
  moment: string,
  scale: "small" | "stress",
  reducedMotion: boolean,
  action: () => Promise<void>,
  settleMs = 450,
): Promise<MomentMeasurement> {
  await window.evaluate(() => {
    const win = globalThis as unknown as {
      __motionProbe?: {
        deltas: number[];
        last: number;
        running: boolean;
        seen: Map<Animation, AnimationRecord>;
      };
    };
    const probe = {
      deltas: [] as number[],
      last: performance.now(),
      running: true,
      seen: new Map<Animation, AnimationRecord>(),
    };
    win.__motionProbe = probe;
    const captureAnimations = () => {
      for (const anim of document.getAnimations()) {
        if (probe.seen.has(anim)) continue;
        const effect = anim.effect;
        let props: string[] = [];
        let duration: number | string = 0;
        let easing = "linear";
        let target = "unknown";
        if (effect instanceof KeyframeEffect) {
          const el = effect.target as Element | null;
          if (el) {
            const tid = el.getAttribute("data-testid");
            target = tid ? `[data-testid="${tid}"]` : `${el.tagName.toLowerCase()}.${el.className}`;
          }
          const timing = effect.getTiming();
          duration =
            typeof timing.duration === "number" ? timing.duration : String(timing.duration);
          easing = timing.easing ?? "linear";
          const kf = effect.getKeyframes();
          const set = new Set<string>();
          for (const frame of kf) {
            for (const key of Object.keys(frame)) {
              if (!["offset", "computedOffset", "easing", "composite"].includes(key)) {
                set.add(key);
              }
            }
          }
          props = [...set];
        }
        const cssAnim = anim as CSSAnimation;
        probe.seen.set(anim, {
          target,
          animationName: cssAnim.animationName ?? anim.id ?? "",
          duration,
          easing,
          properties: props,
          playState: anim.playState,
        });
      }
    };
    const tick = (now: number) => {
      if (!probe.running) return;
      probe.deltas.push(now - probe.last);
      probe.last = now;
      captureAnimations();
      requestAnimationFrame(tick);
    };
    captureAnimations();
    requestAnimationFrame(tick);
  });

  await action();
  await new Promise((r) => setTimeout(r, settleMs));

  const raw = await window.evaluate(() => {
    const win = globalThis as unknown as {
      __motionProbe?: {
        deltas: number[];
        running: boolean;
        seen: Map<Animation, AnimationRecord>;
      };
    };
    const probe = win.__motionProbe;
    if (!probe) return { deltas: [] as number[], animations: [] as AnimationRecord[] };
    probe.running = false;
    return {
      deltas: probe.deltas,
      animations: [...probe.seen.values()],
    };
  });

  const sorted = [...raw.deltas].sort((a, b) => a - b);
  const droppedFrames = raw.deltas.filter((d) => d > 32).length;
  const maxFrameMs = sorted.at(-1) ?? 0;
  const p95FrameMs = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const layoutPropsAnimated = [
    ...new Set(raw.animations.flatMap((a) => a.properties.filter((p) => LAYOUT_PROPS.has(p)))),
  ];

  return {
    moment,
    scale,
    reducedMotion,
    frameCount: raw.deltas.length,
    droppedFrames,
    maxFrameMs: Number(maxFrameMs.toFixed(1)),
    p95FrameMs: Number(p95FrameMs.toFixed(1)),
    animations: raw.animations,
    layoutPropsAnimated,
  };
}

test("Meetings Motion audit: animations, frame times (>32ms), reduced motion, and idle CPU", async () => {
  test.setTimeout(6 * 60_000);
  const measurements: MomentMeasurement[] = [];
  const idleSamples: {
    label: string;
    rendererCpuPct: number;
    totalCpuPct: number;
    activeAnimations: number;
  }[] = [];

  for (const scale of ["small", "stress"] as const) {
    const lines =
      scale === "small"
        ? [
            "Welcome to the weekly check-in.",
            "Revenue rose twelve percent this quarter.",
            "We will send the summary by Friday.",
          ]
        : Array.from(
            { length: 120 },
            (_, i) =>
              `Segment ${i + 1}: Operational update covering Rotterdam warehouse throughput and carrier tariff terms.`,
          );

    const dataDir = await createStressFolder(`motion-${scale}`);
    const { app, window } = await launchApp(dataDir, {
      transcriber: { live: true, lines },
    });
    try {
      await assertNoBuiltInChatModel(window);
      await setWindowSize(app, window, 1600, 900);
      await dismissChatSetup(window);
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.updateSettings({
          device: {
            meetingNoticeAccepted: true,
            transcriptionRoute: "local",
            meetingPanel: false,
          },
        });
      });

      // Idle CPU baseline (no meeting running)
      await new Promise((r) => setTimeout(r, 1500));
      const idleBase = await app.evaluate(({ app: electronApp }) => {
        const metrics = electronApp.getAppMetrics();
        const tab = metrics.find((m) => m.type === "Tab");
        return {
          rendererCpuPct: Number((tab?.cpu.percentCPUUsage ?? 0).toFixed(2)),
          totalCpuPct: Number(
            metrics.reduce((sum, m) => sum + m.cpu.percentCPUUsage, 0).toFixed(2),
          ),
        };
      });
      const idleAnims = await window.evaluate(() => document.getAnimations().length);
      idleSamples.push({
        label: `${scale}:idle-before-recording`,
        ...idleBase,
        activeAnimations: idleAnims,
      });

      // Start recording
      await recordMeeting(window);
      await firstTranscriptLine(window);
      if (scale === "stress") {
        // Let stress lines accumulate
        await new Promise((r) => setTimeout(r, 4000));
      }

      // 1. Open Transcript sheet
      measurements.push(
        await measureMoment(window, "open-transcript-sheet", scale, false, async () => {
          await openMeetingSheet(window);
        }),
      );

      // 2. Toggle Pause my mic
      const sheet = window.getByTestId("meeting-sheet");
      measurements.push(
        await measureMoment(window, "toggle-mic-pause", scale, false, async () => {
          await pointAndClick(window, sheet.getByTestId("meeting-sheet-mic"));
          await expect(sheet.getByTestId("meeting-sheet-mic")).toHaveAttribute(
            "aria-pressed",
            "true",
          );
        }),
      );
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-mic"));

      // 3. Open sheet More menu (popover)
      measurements.push(
        await measureMoment(window, "open-sheet-more-menu", scale, false, async () => {
          await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
        }),
      );
      await window.keyboard.press("Escape");

      // 4. Close Transcript sheet
      measurements.push(
        await measureMoment(window, "close-transcript-sheet", scale, false, async () => {
          await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
          await expect(sheet).toBeHidden();
        }),
      );

      // 5. Reduced motion: open & close sheet
      await window.emulateMedia({ reducedMotion: "reduce" });
      measurements.push(
        await measureMoment(window, "open-transcript-sheet", scale, true, async () => {
          await openMeetingSheet(window);
        }),
      );
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
      await window.emulateMedia({ reducedMotion: "no-preference" });

      // 6. Stop meeting -> check idle CPU & animations after stop
      await stopMeeting(window);
      await new Promise((r) => setTimeout(r, 2500));
      const postStop = await app.evaluate(({ app: electronApp }) => {
        const metrics = electronApp.getAppMetrics();
        const tab = metrics.find((m) => m.type === "Tab");
        return {
          rendererCpuPct: Number((tab?.cpu.percentCPUUsage ?? 0).toFixed(2)),
          totalCpuPct: Number(
            metrics.reduce((sum, m) => sum + m.cpu.percentCPUUsage, 0).toFixed(2),
          ),
        };
      });
      const postStopAnims = await window.evaluate(() =>
        document.getAnimations().map((a) => ({
          name: (a as CSSAnimation).animationName ?? a.id ?? "",
          playState: a.playState,
        })),
      );
      idleSamples.push({
        label: `${scale}:idle-after-stop`,
        ...postStop,
        activeAnimations: postStopAnims.length,
      });
    } finally {
      await app.close().catch(() => undefined);
      await removeDataFolder(dataDir);
    }
  }

  await mkdir(METRICS_DIR, { recursive: true });
  await writeFile(
    join(METRICS_DIR, "motion-audit.json"),
    `${JSON.stringify({ measurements, idleSamples }, null, 2)}\n`,
  );

  for (const m of measurements) {
    expect(m.frameCount, `${m.moment} (${m.scale}) recorded rAF frames`).toBeGreaterThan(0);
    expect(m.droppedFrames, `${m.moment} (${m.scale}) dropped frames (>32ms)`).toBe(0);
    expect(m.layoutPropsAnimated, `${m.moment} (${m.scale}) animated layout props`).toEqual([]);
    if (m.reducedMotion) {
      const runningUnderReduced = m.animations.filter(
        (a) => typeof a.duration !== "number" || a.duration > 0,
      );
      expect(runningUnderReduced, `${m.moment} (${m.scale}) animated under reduced motion`).toEqual(
        [],
      );
    }
  }
  for (const sample of idleSamples) {
    expect(sample.activeAnimations, `${sample.label} active animations while idle`).toBe(0);
    expect(sample.rendererCpuPct, `${sample.label} renderer idle CPU %`).toBeLessThan(5);
  }
});
