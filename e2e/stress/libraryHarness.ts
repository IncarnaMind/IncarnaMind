import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ElectronApplication, _electron as electron, type Page } from "@playwright/test";
import type { CoreBridge, Document } from "../../src/core/api";
import { APP_ARGS, homeEnv, KEYCHAIN_ARGS } from "../../tests/helpers/home";
import { type FrameStats, memory, sealShell, startFrames } from "../audit/harness";
import { launchEnvironment, standIns } from "../launchEnvironment";
import { assertTestBuild } from "../testBuild";

export const REPO_ROOT = resolve(__dirname, "..", "..");
export const STRESS_OUT = resolve(
  process.env.STRESS_OUT ?? join(REPO_ROOT, "test-results", "stress-library"),
);
export const STILLS_DIR = join(STRESS_OUT, "stills");

export function ensureStressDirs(): void {
  mkdirSync(STRESS_OUT, { recursive: true });
  mkdirSync(STILLS_DIR, { recursive: true });
}

/** Creates a temporary directory inside the worktree's ignored `test-results/stress-library/` folder. */
export function worktreeTempDir(prefix: string): string {
  ensureStressDirs();
  return mkdtempSync(join(STRESS_OUT, `tmp-${prefix}-`));
}

export function removeWorktreeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

export interface StressApp {
  app: ElectronApplication;
  window: Page;
  home: string;
  dataDir: string;
  pid: number;
  timing: {
    launchMs: number;
    toFirstContentfulPaintMs: number | null;
    toInteractiveMs: number;
  };
}

export interface StressLaunchOptions {
  dataDir: string;
  home?: string;
  fakeChat?: boolean;
  examples?: boolean;
  firstRunSetup?: boolean;
  readyTestId?: string | null;
  extraEnv?: Record<string, string>;
}

/**
 * Launches the built Electron test bundle with temporary HOME and dataDir inside the worktree,
 * `--use-mock-keychain`, and `INCARNAMIND_TEST_NO_FOCUS=1`.
 */
export async function launchStressApp(options: StressLaunchOptions): Promise<StressApp> {
  assertTestBuild();
  const home = options.home ?? worktreeTempDir("home");
  const env = launchEnvironment({
    INCARNAMIND_TEST_EXAMPLES: options.examples || options.firstRunSetup ? "1" : undefined,
    INCARNAMIND_TEST_FIRST_RUN_SETUP: options.firstRunSetup ? "1" : undefined,
    INCARNAMIND_FAKE_CHAT: options.fakeChat ? "1" : undefined,
    INCARNAMIND_DATA_DIR: options.dataDir,
    INCARNAMIND_TEST_HOOKS: "1",
    INCARNAMIND_TEST_NO_FOCUS: "1",
    ...standIns(),
    INCARNAMIND_TEST_AUDIO: "fake",
    ...homeEnv(home),
    ...(options.extraEnv ?? {}),
  });

  const launchMs = Date.now();
  const app = await electron.launch({
    args: [...KEYCHAIN_ARGS, REPO_ROOT, ...APP_ARGS],
    env,
  });
  const pid = app.process().pid ?? 0;
  await sealShell(app);
  const window = await app.firstWindow();
  let interactiveMs = Date.now();
  const readyId =
    options.readyTestId !== undefined
      ? options.readyTestId
      : options.firstRunSetup
        ? "first-run-setup"
        : "plus-menu";
  if (readyId) {
    await window.getByTestId(readyId).waitFor({ timeout: 90_000 });
    interactiveMs = Date.now();
  }
  const fcpMs = await window
    .evaluate(() => {
      const paint = performance
        .getEntriesByType("paint")
        .find((entry) => entry.name === "first-contentful-paint");
      return paint ? performance.timeOrigin + paint.startTime : null;
    })
    .catch(() => null);
  return {
    app,
    window,
    home,
    dataDir: options.dataDir,
    pid,
    timing: {
      launchMs,
      toFirstContentfulPaintMs: fcpMs !== null ? Math.round(fcpMs - launchMs) : null,
      toInteractiveMs: interactiveMs - launchMs,
    },
  };
}

export async function closeStressApp(
  launched: StressApp,
  options: { keepHome?: boolean } = {},
): Promise<void> {
  await launched.app.close().catch(() => undefined);
  if (!options.keepHome) removeWorktreeDir(launched.home);
}

export async function setAppearance(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (mode) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, theme);
  await window.locator(`html[data-theme="${theme}"]`).waitFor({ timeout: 10_000 });
  await window.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY) {
        animation.finish();
      }
    }
  });
}

export async function setMotionMode(window: Page, mode: "on" | "reduced" | "off"): Promise<void> {
  await window.evaluate(async (motion) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { motion } });
  }, mode);
  await window.locator(`html[data-motion="${mode}"]`).waitFor({ timeout: 10_000 });
}

export interface RecordedAnimation {
  target: string;
  properties: string[];
  durationMs: number | string;
  easing: string;
  iterations: number | string;
  animatesLayout: boolean;
}

export interface MotionRecord {
  moment: string;
  mode: string;
  wallMs: number;
  frames: number;
  droppedFrames: number;
  maxFrameMs: number;
  animations: RecordedAnimation[];
  layoutAnimated: boolean;
}

/**
 * Records `document.getAnimations()` and rAF frame deltas (> 32 ms = dropped frame at 60 Hz)
 * across a UI interaction plus a 450 ms settle window.
 */
export async function measureMotion(
  window: Page,
  moment: string,
  action: () => Promise<void>,
  settleMs = 450,
): Promise<MotionRecord> {
  const mode = (await window.locator("html").getAttribute("data-motion")) ?? "unknown";
  await window.evaluate(() => {
    const g = globalThis as unknown as {
      __stressMotion?: {
        stop: () => {
          frames: number;
          droppedFrames: number;
          maxFrameMs: number;
          animations: Array<{
            target: string;
            properties: string[];
            durationMs: number | string;
            easing: string;
            iterations: number | string;
            animatesLayout: boolean;
          }>;
        };
      };
    };
    const LAYOUT_RE =
      /^(width|height|top|left|right|bottom|margin|padding|gap|grid|flex|max-?height|min-?height|max-?width|min-?width)/i;
    let running = true;
    let last = performance.now();
    let frames = 0;
    let droppedFrames = 0;
    let maxFrameMs = 0;
    const seen = new Map<
      string,
      {
        target: string;
        properties: string[];
        durationMs: number | string;
        easing: string;
        iterations: number | string;
        animatesLayout: boolean;
      }
    >();

    const describeTarget = (el: Element | null): string => {
      if (!el) return "unknown";
      const tid = el.getAttribute("data-testid");
      if (tid) return `[data-testid="${tid}"]`;
      const cls =
        typeof el.className === "string"
          ? el.className.trim().split(/\s+/).slice(0, 2).join(".")
          : "";
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}`;
    };

    const sampleAnimations = () => {
      for (const anim of document.getAnimations()) {
        if (anim.playState === "idle") continue;
        const effect = anim.effect as KeyframeEffect | null;
        if (!effect || typeof effect.getKeyframes !== "function") continue;
        const keyframes = effect.getKeyframes();
        const props = new Set<string>();
        for (const frame of keyframes) {
          for (const key of Object.keys(frame)) {
            if (
              key === "offset" ||
              key === "computedOffset" ||
              key === "easing" ||
              key === "composite"
            ) {
              continue;
            }
            props.add(key);
          }
        }
        const properties = [...props].sort();
        const timing = effect.getComputedTiming();
        const target = describeTarget(effect.target instanceof Element ? effect.target : null);
        const durationMs =
          typeof timing.duration === "number"
            ? Math.round(timing.duration)
            : String(timing.duration);
        const easing = String(effect.getTiming().easing ?? "linear");
        const iterations =
          timing.iterations === Number.POSITIVE_INFINITY
            ? "Infinity"
            : Number(timing.iterations ?? 1);
        const animatesLayout = properties.some((prop) => LAYOUT_RE.test(prop));
        const key = `${target}|${properties.join(",")}|${durationMs}|${easing}|${iterations}`;
        if (!seen.has(key)) {
          seen.set(key, { target, properties, durationMs, easing, iterations, animatesLayout });
        }
      }
    };

    const tick = (now: number) => {
      if (!running) return;
      const dt = now - last;
      last = now;
      frames++;
      if (dt > maxFrameMs) maxFrameMs = dt;
      if (dt > 32) droppedFrames++;
      sampleAnimations();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    g.__stressMotion = {
      stop: () => {
        running = false;
        sampleAnimations();
        return {
          frames,
          droppedFrames,
          maxFrameMs: Math.round(maxFrameMs * 10) / 10,
          animations: [...seen.values()],
        };
      },
    };
  });

  const t0 = Date.now();
  await action();
  await new Promise((resolve) => setTimeout(resolve, settleMs));
  const wallMs = Date.now() - t0;
  const stats = await window.evaluate(() => {
    const g = globalThis as unknown as {
      __stressMotion?: {
        stop: () => {
          frames: number;
          droppedFrames: number;
          maxFrameMs: number;
          animations: RecordedAnimation[];
        };
      };
    };
    return (
      g.__stressMotion?.stop() ?? { frames: 0, droppedFrames: 0, maxFrameMs: 0, animations: [] }
    );
  });
  return {
    moment,
    mode,
    wallMs,
    ...stats,
    layoutAnimated: stats.animations.some((a) => a.animatesLayout),
  };
}

/** Measures idle CPU% and checks for any looping `document.getAnimations()` still running at rest. */
export async function measureIdleCpu(
  app: ElectronApplication,
  window: Page,
  sampleMs = 3000,
): Promise<{
  avgCpuPercent: number;
  maxCpuPercent: number;
  runningLoopAnimations: Array<{
    target: string;
    properties: string[];
    durationMs: number | string;
  }>;
}> {
  // Prime Electron's CPU usage counters
  await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics());
  const samples: number[] = [];
  const steps = Math.max(2, Math.floor(sampleMs / 500));
  for (let i = 0; i < steps; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const totalCpu = await app.evaluate(({ app: electronApp }) =>
      electronApp
        .getAppMetrics()
        .reduce((sum, metric) => sum + (metric.cpu?.percentCPUUsage ?? 0), 0),
    );
    samples.push(Math.round(totalCpu * 10) / 10);
  }
  const runningLoopAnimations = await window.evaluate(() => {
    const out: Array<{ target: string; properties: string[]; durationMs: number | string }> = [];
    for (const anim of document.getAnimations()) {
      if (anim.playState !== "running") continue;
      const effect = anim.effect as KeyframeEffect | null;
      if (!effect || typeof effect.getKeyframes !== "function") continue;
      const timing = effect.getComputedTiming();
      if (timing.iterations !== Number.POSITIVE_INFINITY) continue;
      const el = effect.target instanceof Element ? effect.target : null;
      const tid = el?.getAttribute("data-testid");
      const target = tid ? `[data-testid="${tid}"]` : (el?.tagName.toLowerCase() ?? "unknown");
      const props = new Set<string>();
      for (const frame of effect.getKeyframes()) {
        for (const key of Object.keys(frame)) {
          if (
            key === "offset" ||
            key === "computedOffset" ||
            key === "easing" ||
            key === "composite"
          ) {
            continue;
          }
          props.add(key);
        }
      }
      out.push({
        target,
        properties: [...props].sort(),
        durationMs:
          typeof timing.duration === "number"
            ? Math.round(timing.duration)
            : String(timing.duration),
      });
    }
    return out;
  });
  const avgCpuPercent =
    Math.round((samples.reduce((sum, n) => sum + n, 0) / samples.length) * 10) / 10;
  const maxCpuPercent = Math.max(...samples);
  return { avgCpuPercent, maxCpuPercent, runningLoopAnimations };
}

export interface StillEntry {
  id: string;
  file: string;
  screen: string;
  state: string;
  width: number;
  language: "en" | "zh-CN";
  theme: "light" | "dark";
  notes: string;
}

export async function captureStill(
  window: Page,
  entry: Omit<StillEntry, "file">,
): Promise<StillEntry> {
  ensureStressDirs();
  const file = `${entry.id}.png`;
  await window.evaluate(async () => {
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY) {
        animation.finish();
      }
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await window.screenshot({ path: join(STILLS_DIR, file) });
  const full: StillEntry = { ...entry, file };
  const listFile = join(STRESS_OUT, "stills.json");
  let existing: StillEntry[] = [];
  if (existsSync(listFile)) {
    try {
      existing = JSON.parse(readFileSync(listFile, "utf8")) as StillEntry[];
    } catch {
      existing = [];
    }
  }
  const idx = existing.findIndex((item) => item.id === full.id);
  if (idx >= 0) existing[idx] = full;
  else existing.push(full);
  writeFileSync(listFile, JSON.stringify(existing, null, 2));
  return full;
}

export function recordResult(caseId: string, data: Record<string, unknown>): void {
  ensureStressDirs();
  const file = join(STRESS_OUT, "results.json");
  let all: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      all = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      all = {};
    }
  }
  all[caseId] = { recordedAt: new Date().toISOString(), ...data };
  writeFileSync(file, JSON.stringify(all, null, 2));
}

export function readAppLogErrors(dataDir: string): { totalLines: number; errors: string[] } {
  const candidates = [join(dataDir, "app.log"), join(dataDir, "logs", "app.log")];
  const logFile = candidates.find((candidate) => existsSync(candidate));
  if (!logFile) return { totalLines: 0, errors: [] };
  const lines = readFileSync(logFile, "utf8").split("\n").filter(Boolean);
  const errors = lines.filter((line) => /\bERROR\b/.test(line)).slice(-30);
  return { totalLines: lines.length, errors };
}

/** Compares live Library Documents against expected file basenames/paths on disk. */
export async function listDocumentsFromWindow(window: Page): Promise<Document[]> {
  return window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
}

/** Measures an async action's wall time, frame/long-task stats, and ending memory. */
export async function measureAction<T>(
  app: ElectronApplication,
  window: Page,
  action: () => Promise<T>,
): Promise<{
  value: T;
  wallMs: number;
  frames: FrameStats;
  memoryMB: { totalMB: number; byType: Record<string, number> };
}> {
  const stopFrames = await startFrames(window);
  const t0 = Date.now();
  const value = await action();
  const wallMs = Date.now() - t0;
  const frames = await stopFrames();
  const memoryMB = await memory(app);
  return { value, wallMs, frames, memoryMB };
}

/** Writes one HTML review page (`test-results/stress-library/index.html`) showing every captured still with notes. */
export function buildReviewIndexHtml(): string {
  ensureStressDirs();
  const listFile = join(STRESS_OUT, "stills.json");
  const stills: StillEntry[] = existsSync(listFile)
    ? (JSON.parse(readFileSync(listFile, "utf8")) as StillEntry[])
    : [];
  const resultsFile = join(STRESS_OUT, "results.json");
  const results: Record<string, unknown> = existsSync(resultsFile)
    ? (JSON.parse(readFileSync(resultsFile, "utf8")) as Record<string, unknown>)
    : {};

  const esc = (value: string) =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");

  const cards = stills
    .map(
      (still) => `
      <section class="still-card" id="${esc(still.id)}">
        <header>
          <h2>${esc(still.screen)} — ${esc(still.state)}</h2>
          <span class="meta">${still.width}px · ${esc(still.language)} · ${esc(still.theme)}</span>
        </header>
        <div class="grid">
          <a href="stills/${esc(still.file)}" target="_blank">
            <img src="stills/${esc(still.file)}" alt="${esc(still.id)}" loading="lazy" />
          </a>
          <div class="notes">
            <h3>Control &amp; state notes</h3>
            <p>${esc(still.notes)}</p>
          </div>
        </div>
      </section>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Library Stress Pass (#4226) — Stills &amp; Metrics</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif; margin: 24px; background: #f4f5f7; color: #17191c; }
  h1 { font-size: 24px; margin: 0 0 8px; }
  .summary { background: #fff; border: 1px solid #e3e5e9; border-radius: 8px; padding: 16px; margin-bottom: 24px; overflow-x: auto; }
  .still-card { background: #fff; border: 1px solid #e3e5e9; border-radius: 8px; padding: 16px; margin-bottom: 20px; }
  .still-card header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 12px; gap: 12px; }
  .still-card h2 { font-size: 16px; margin: 0; }
  .meta { color: #656b74; font-size: 12px; }
  .grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(260px, 1fr); gap: 16px; align-items: start; }
  img { width: 100%; border: 1px solid #d5d8dd; border-radius: 6px; display: block; }
  .notes h3 { font-size: 13px; margin: 0 0 6px; color: #4a4f57; }
  .notes p { font-size: 14px; line-height: 1.5; margin: 0; white-space: pre-wrap; }
  pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; margin: 0; }
</style>
</head>
<body>
  <h1>Library Stress Pass (#4226) — Stills &amp; Measurements</h1>
  <p>${stills.length} captured stills (test data only).</p>
  <details class="summary"><summary>Raw measurements (results.json)</summary><pre>${esc(JSON.stringify(results, null, 2))}</pre></details>
  ${cards}
</body>
</html>`;
  const outPath = join(STRESS_OUT, "index.html");
  writeFileSync(outPath, html);
  return outPath;
}
