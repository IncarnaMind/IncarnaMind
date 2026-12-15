import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page } from "@playwright/test";
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { CITATION_NODE, type CoreBridge, MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { setLanguage, setWindowSize } from "../app";

const appDir = resolve(__dirname, "..", "..");
export const STRESS_OUT = resolve(appDir, "test-results", "stress-note");
export const UI_OUT = resolve(appDir, "test-results", "stress-note-ui");
export const STILLS_DIR = join(UI_OUT, "stills");

const mindSchema = getSchema(noteExtensions());

export interface SavedCitationInfo {
  documentId: string;
  quote: string;
  location: string;
  check: string;
  page: number | null;
  blockIndex: number;
  precedingText: string;
}

export interface SavedNoteFingerprint {
  blocks: string[];
  tableCells: string[];
  citations: SavedCitationInfo[];
  fullText: string;
  wordCount: number;
}

export interface ProcessMemorySnapshot {
  totalMB: number;
  byType: Record<string, number>;
}

export interface FrameStats {
  count: number;
  maxMs: number;
  p95Ms: number;
  p50Ms: number;
}

export interface UiStillMeta {
  name: string;
  file: string;
  caseId: string;
  state: string;
  width: number;
  height: number;
  lang: "en" | "zh-CN";
  theme: "light" | "dark";
  notes: string;
}

/** Reads the saved Yjs Note content through the core bridge and extracts blocks, table cells, and Citation attachments. */
export async function readSavedNoteFingerprint(
  window: Page,
  mindId: string,
): Promise<SavedNoteFingerprint> {
  const bytes = await window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const snapshots = await bridge.readMindContents([id]);
    const snap = snapshots[0];
    if (!snap) return null;
    return Array.from(snap.state);
  }, mindId);
  if (!bytes) throw new Error(`Note snapshot not found for mindId=${mindId}`);

  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Uint8Array.from(bytes));
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const root = yXmlFragmentToProseMirrorRootNode(fragment, mindSchema);
    const blocks: string[] = [];
    const tableCells: string[] = [];
    const citations: SavedCitationInfo[] = [];

    let blockIndex = 0;
    root.descendants((node) => {
      if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
        tableCells.push(node.textContent.trim());
      }
      if (
        node.type.name === "paragraph" ||
        node.type.name === "heading" ||
        node.type.name === "listItem"
      ) {
        const text = node.textContent.trim();
        if (text.length > 0 && node.type.name !== "listItem") {
          blocks.push(text);
          let running = "";
          node.descendants((child) => {
            if (child.isText) {
              running += child.text ?? "";
            } else if (child.type.name === CITATION_NODE) {
              citations.push({
                documentId: String(child.attrs.documentId ?? ""),
                quote: String(child.attrs.quote ?? ""),
                location: String(child.attrs.location ?? ""),
                check: String(child.attrs.check ?? ""),
                page: typeof child.attrs.page === "number" ? child.attrs.page : null,
                blockIndex,
                precedingText: running.trim(),
              });
            }
          });
          blockIndex += 1;
        }
      }
      return true;
    });

    const fullText = root.textBetween(0, root.content.size, "\n").trim();
    const wordCount = fullText.split(/\s+/).filter((token) => token.length > 0).length;

    return { blocks, tableCells, citations, fullText, wordCount };
  } finally {
    doc.destroy();
  }
}

export interface ExpectedCitationEntry {
  handle: string;
  documentId: string;
  quote: string;
}

export interface ExpectedNoteBlock {
  text: string;
  citations: ExpectedCitationEntry[];
}

export interface ExpectedNoteManifest {
  blocks: ExpectedNoteBlock[];
  tableCells: string[];
}

export interface ExpectedChangesManifest {
  changes: {
    paragraph: string;
    blocks: ExpectedNoteBlock[];
    tableCells: string[];
  }[];
}

const normalizeSentText = (raw: string): string =>
  raw
    .replace(/\s+([.,;!?。！？，；])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

export function readExpectedManifest<T>(scenarioDir: string, key: string): T {
  return JSON.parse(readFileSync(join(scenarioDir, `expected.${key}.json`), "utf8")) as T;
}

/**
 * Compares the saved Note block-by-block, table-cell-by-table-cell, and Citation-by-Citation
 * (block index, Document id, and exact quote) against what the stand-in AI sent.
 */
export function assertNoteMatchesExpected(
  fp: SavedNoteFingerprint,
  expectedBlocks: readonly ExpectedNoteBlock[],
  expectedTableCells?: readonly string[],
): void {
  expect(
    fp.blocks.length,
    `Saved Note block count (${fp.blocks.length}) must equal sent count (${expectedBlocks.length})`,
  ).toBe(expectedBlocks.length);

  for (let i = 0; i < expectedBlocks.length; i += 1) {
    const actual = normalizeSentText(fp.blocks[i] ?? "");
    const want = normalizeSentText(expectedBlocks[i]?.text ?? "");
    expect(actual, `Block ${i} text mismatch`).toBe(want);
  }

  if (expectedTableCells !== undefined) {
    expect(
      fp.tableCells.length,
      `Saved table cell count (${fp.tableCells.length}) must equal sent count (${expectedTableCells.length})`,
    ).toBe(expectedTableCells.length);
    for (let i = 0; i < expectedTableCells.length; i += 1) {
      expect(normalizeSentText(fp.tableCells[i] ?? ""), `Table cell ${i} mismatch`).toBe(
        normalizeSentText(expectedTableCells[i] ?? ""),
      );
    }
  }

  const expectedCitations: { blockIndex: number; documentId: string; quote: string }[] = [];
  for (let i = 0; i < expectedBlocks.length; i += 1) {
    for (const c of expectedBlocks[i]?.citations ?? []) {
      expectedCitations.push({ blockIndex: i, documentId: c.documentId, quote: c.quote });
    }
  }

  expect(
    fp.citations.length,
    `Saved Citation count (${fp.citations.length}) must equal sent count (${expectedCitations.length})`,
  ).toBe(expectedCitations.length);

  for (let k = 0; k < expectedCitations.length; k += 1) {
    const actual = fp.citations[k];
    const want = expectedCitations[k];
    expect(actual?.blockIndex, `Citation ${k} attached to wrong block`).toBe(want?.blockIndex);
    expect(actual?.documentId, `Citation ${k} points to wrong Document`).toBe(want?.documentId);
    expect(
      normalizeSentText(actual?.quote ?? ""),
      `Citation ${k} at block ${want?.blockIndex} quote mismatch`,
    ).toBe(normalizeSentText(want?.quote ?? ""));
  }
}

/**
 * Verifies every expected text fragment appears exactly once (nothing lost, nothing doubled)
 * and every expected Citation is attached to a sentence containing its anchor snippet.
 */
export function assertNoteIntegrity(
  fp: SavedNoteFingerprint,
  expected: {
    exactFragments?: string[];
    expectedTableCells?: string[];
    minCitations?: number;
    citationAnchors?: { sentenceIncludes: string; quoteIncludes?: string }[];
    forbiddenFragments?: string[];
  },
): void {
  for (const frag of expected.exactFragments ?? []) {
    const hits = fp.fullText.split(frag).length - 1;
    expect(hits, `Expected fragment exactly once (got ${hits}): ${frag.slice(0, 80)}`).toBe(1);
  }
  for (const cell of expected.expectedTableCells ?? []) {
    const hits = fp.tableCells.filter((c) => c.includes(cell)).length;
    expect(hits, `Expected table cell exactly once (got ${hits}): ${cell}`).toBe(1);
  }
  for (const bad of expected.forbiddenFragments ?? []) {
    expect(fp.fullText, `Forbidden fragment leaked into Note: ${bad}`).not.toContain(bad);
  }
  if (expected.minCitations !== undefined) {
    expect(
      fp.citations.length,
      `Expected at least ${expected.minCitations} Citations in saved Note`,
    ).toBeGreaterThanOrEqual(expected.minCitations);
  }
  for (const anchor of expected.citationAnchors ?? []) {
    const matched = fp.citations.find(
      (c) =>
        c.precedingText.includes(anchor.sentenceIncludes) &&
        (!anchor.quoteIncludes || c.quote.includes(anchor.quoteIncludes)),
    );
    expect(
      matched,
      `Expected Citation attached to sentence containing "${anchor.sentenceIncludes}"`,
    ).toBeTruthy();
  }
}

/** Measures Electron working-set memory in MB across all app processes. */
export async function measureMemory(app: ElectronApplication): Promise<ProcessMemorySnapshot> {
  const metrics = await app.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .map((m) => ({ type: m.type, name: m.name ?? "", kb: m.memory.workingSetSize })),
  );
  const byType: Record<string, number> = {};
  for (const m of metrics) {
    const key = m.type === "Utility" && m.name ? `Utility:${m.name}` : m.type;
    byType[key] = Math.round(((byType[key] ?? 0) + m.kb / 1024) * 10) / 10;
  }
  const totalMB = Math.round(metrics.reduce((sum, m) => sum + m.kb / 1024, 0));
  return { totalMB, byType };
}

export async function startFrameProbe(window: Page): Promise<void> {
  await window.evaluate(() => {
    const state = { running: true, last: 0, deltas: [] as number[] };
    (globalThis as unknown as { __stressFrameProbe?: typeof state }).__stressFrameProbe = state;
    const tick = (now: number) => {
      if (!state.running) return;
      if (state.last > 0) state.deltas.push(now - state.last);
      state.last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

export async function stopFrameProbe(window: Page): Promise<FrameStats> {
  return window.evaluate(() => {
    const state = (
      globalThis as unknown as { __stressFrameProbe?: { running: boolean; deltas: number[] } }
    ).__stressFrameProbe;
    if (!state) return { count: 0, maxMs: 0, p95Ms: 0, p50Ms: 0 };
    state.running = false;
    const sorted = [...state.deltas].sort((a, b) => a - b);
    const pick = (q: number) =>
      sorted.length === 0
        ? 0
        : Math.round(
            (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0) * 10,
          ) / 10;
    return {
      count: sorted.length,
      maxMs: Math.round((sorted.at(-1) ?? 0) * 10) / 10,
      p95Ms: pick(0.95),
      p50Ms: pick(0.5),
    };
  });
}

export async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (theme) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: theme } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

/** Captures a whole-window still and records it in the UI review manifest. */
export async function captureUiStill(
  app: ElectronApplication,
  window: Page,
  opts: {
    name: string;
    caseId: string;
    state: string;
    width: number;
    height: number;
    lang: "en" | "zh-CN";
    theme: "light" | "dark";
    notes: string;
  },
): Promise<void> {
  await mkdir(STILLS_DIR, { recursive: true });
  await setLanguage(window, opts.lang);
  await setAppearance(window, opts.theme);
  await setWindowSize(app, window, opts.width, opts.height);
  await expect(window.locator('[data-answers-wait="true"]')).toHaveCount(0, { timeout: 2_000 });
  await window.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const file = `${opts.name}-${opts.width}-${opts.lang}-${opts.theme}.png`;
  await window.screenshot({ path: join(STILLS_DIR, file), animations: "disabled" });

  const manifestPath = join(UI_OUT, "manifest.json");
  let entries: UiStillMeta[] = [];
  try {
    entries = JSON.parse(readFileSync(manifestPath, "utf8")) as UiStillMeta[];
  } catch {
    entries = [];
  }
  const entry: UiStillMeta = { ...opts, file };
  const idx = entries.findIndex((e) => e.file === file);
  if (idx >= 0) entries[idx] = entry;
  else entries.push(entry);
  writeFileSync(manifestPath, `${JSON.stringify(entries, null, 2)}\n`);
}

/** Captures a state across both widths (1100 and 1600), both languages (EN and ZH), light and dark. */
export async function captureStateMatrix(
  app: ElectronApplication,
  window: Page,
  opts: {
    name: string;
    caseId: string;
    state: string;
    notes: string;
    restore?: { width: number; height: number; lang: "en" | "zh-CN"; theme: "light" | "dark" };
  },
): Promise<void> {
  const variants: {
    width: number;
    height: number;
    lang: "en" | "zh-CN";
    theme: "light" | "dark";
  }[] = [
    { width: 1600, height: 950, lang: "en", theme: "light" },
    { width: 1600, height: 950, lang: "en", theme: "dark" },
    { width: 1100, height: 800, lang: "zh-CN", theme: "light" },
    { width: 1100, height: 800, lang: "zh-CN", theme: "dark" },
  ];
  for (const v of variants) {
    await captureUiStill(app, window, {
      name: opts.name,
      caseId: opts.caseId,
      state: opts.state,
      notes: opts.notes,
      ...v,
    });
  }
  const r = opts.restore ?? { width: 1600, height: 950, lang: "en", theme: "light" };
  await setLanguage(window, r.lang);
  await setAppearance(window, r.theme);
  await setWindowSize(app, window, r.width, r.height);
}

export interface MotionAuditSample {
  moment: string;
  scale: "small" | "stress" | "reduced-motion";
  frames: FrameStats & { droppedOver32ms: number };
  longTasks: number;
  longTaskTotalMs: number;
  animations: {
    target: string;
    properties: string[];
    durationMs: number | string;
    easing: string;
    iterations: number | string;
  }[];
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
  "marginTop",
  "marginBottom",
  "marginLeft",
  "marginRight",
  "padding",
  "paddingTop",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
  "minHeight",
  "maxHeight",
]);

/**
 * Measures animations (`document.getAnimations()`) and frame times (`requestAnimationFrame`)
 * during a user-visible moment, checking for dropped frames (>32 ms) and layout-property animations.
 */
export async function measureMotionMoment(
  window: Page,
  moment: string,
  scale: "small" | "stress" | "reduced-motion",
  action: () => Promise<void>,
  settleMs = 400,
): Promise<MotionAuditSample> {
  await window.evaluate(() => {
    const state = {
      running: true,
      last: 0,
      deltas: [] as number[],
      longTasks: 0,
      longTaskTotalMs: 0,
      observer: null as PerformanceObserver | null,
      seen: new Map<
        string,
        {
          target: string;
          properties: string[];
          durationMs: number | string;
          easing: string;
          iterations: number | string;
        }
      >(),
    };
    try {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks += 1;
          state.longTaskTotalMs += entry.duration;
        }
      });
      obs.observe({ entryTypes: ["longtask"] });
      state.observer = obs;
    } catch {
      // longtask observer unavailable
    }
    (globalThis as unknown as { __motionAudit?: typeof state }).__motionAudit = state;
    const sampleAnimations = () => {
      for (const anim of document.getAnimations()) {
        if (anim.playState !== "running") continue;
        const effect = anim.effect as KeyframeEffect | null;
        if (!effect || typeof effect.getKeyframes !== "function") continue;
        const targetEl = effect.target as HTMLElement | null;
        const target = targetEl
          ? `${targetEl.tagName.toLowerCase()}${targetEl.dataset?.testid ? `[data-testid="${targetEl.dataset.testid}"]` : targetEl.className ? `.${String(targetEl.className).trim().split(/\s+/).slice(0, 2).join(".")}` : ""}`
          : "unknown";
        const props = new Set<string>();
        for (const kf of effect.getKeyframes()) {
          for (const k of Object.keys(kf)) {
            if (k !== "offset" && k !== "computedOffset" && k !== "easing" && k !== "composite") {
              props.add(k);
            }
          }
        }
        const timing = effect.getTiming();
        const sig = `${target}|${[...props].sort().join(",")}|${String(timing.duration)}`;
        if (!state.seen.has(sig)) {
          const rawDuration = timing.duration;
          const durationMs =
            typeof rawDuration === "number" ? rawDuration : String(rawDuration ?? 0);
          state.seen.set(sig, {
            target,
            properties: [...props].sort(),
            durationMs,
            easing: String(timing.easing ?? ""),
            iterations: timing.iterations ?? 1,
          });
        }
      }
    };
    const tick = (now: number) => {
      if (!state.running) return;
      if (state.last > 0) state.deltas.push(now - state.last);
      state.last = now;
      sampleAnimations();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await action();
  await window.waitForTimeout(settleMs);

  const raw = await window.evaluate(() => {
    const state = (
      globalThis as unknown as {
        __motionAudit?: {
          running: boolean;
          deltas: number[];
          longTasks: number;
          longTaskTotalMs: number;
          observer: PerformanceObserver | null;
          seen: Map<
            string,
            {
              target: string;
              properties: string[];
              durationMs: number | string;
              easing: string;
              iterations: number | string;
            }
          >;
        };
      }
    ).__motionAudit;
    if (!state) return { deltas: [] as number[], animations: [], longTasks: 0, longTaskTotalMs: 0 };
    state.running = false;
    state.observer?.disconnect();
    return {
      deltas: state.deltas,
      animations: [...state.seen.values()],
      longTasks: state.longTasks,
      longTaskTotalMs: Math.round(state.longTaskTotalMs * 10) / 10,
    };
  });

  const sorted = [...raw.deltas].sort((a, b) => a - b);
  const pick = (q: number) =>
    sorted.length === 0
      ? 0
      : Math.round((sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0) * 10) /
        10;
  const droppedOver32ms = raw.deltas.filter((d) => d > 32).length;
  const layoutPropsAnimated = [
    ...new Set(raw.animations.flatMap((a) => a.properties.filter((p) => LAYOUT_PROPS.has(p)))),
  ];

  const sample: MotionAuditSample = {
    moment,
    scale,
    frames: {
      count: sorted.length,
      maxMs: Math.round((sorted.at(-1) ?? 0) * 10) / 10,
      p95Ms: pick(0.95),
      p50Ms: pick(0.5),
      droppedOver32ms,
    },
    longTasks: raw.longTasks,
    longTaskTotalMs: raw.longTaskTotalMs,
    animations: raw.animations,
    layoutPropsAnimated,
  };
  recordMetric(`motion_${moment}_${scale}`, sample as unknown as Record<string, unknown>);
  return sample;
}

/**
 * Runs `measureMotionMoment` three times and returns median frame stats while taking the union of
 * animations and layout-property animations across all runs, matching `measureMotionMedian`.
 */
export async function measureMotionMomentMedian(
  window: Page,
  moment: string,
  scale: "small" | "stress" | "reduced-motion",
  action: () => Promise<void>,
  resetBetweenRuns?: () => Promise<void>,
  settleMs = 450,
  runs = 3,
): Promise<MotionAuditSample> {
  const samples: MotionAuditSample[] = [];
  for (let i = 0; i < runs; i++) {
    samples.push(await measureMotionMoment(window, moment, scale, action, settleMs));
    if (i < runs - 1 && resetBetweenRuns) {
      await resetBetweenRuns();
      await window.waitForTimeout(250);
    }
  }
  const mid = Math.floor(samples.length / 2);
  const medianOf = (values: number[]) => [...values].sort((a, b) => a - b)[mid] ?? 0;
  const seenAnims = new Map<string, MotionAuditSample["animations"][number]>();
  for (const s of samples) {
    for (const a of s.animations) {
      const key = `${a.target}|${a.properties.join(",")}|${String(a.durationMs)}`;
      if (!seenAnims.has(key)) seenAnims.set(key, a);
    }
  }
  const combined: MotionAuditSample = {
    moment,
    scale,
    frames: {
      count: medianOf(samples.map((s) => s.frames.count)),
      maxMs: medianOf(samples.map((s) => s.frames.maxMs)),
      p95Ms: medianOf(samples.map((s) => s.frames.p95Ms)),
      p50Ms: medianOf(samples.map((s) => s.frames.p50Ms)),
      droppedOver32ms: medianOf(samples.map((s) => s.frames.droppedOver32ms)),
    },
    longTasks: medianOf(samples.map((s) => s.longTasks)),
    longTaskTotalMs: medianOf(samples.map((s) => s.longTaskTotalMs)),
    animations: [...seenAnims.values()],
    layoutPropsAnimated: [...new Set(samples.flatMap((s) => s.layoutPropsAnimated))],
  };
  recordMetric(`motion_${moment}_${scale}`, {
    ...combined,
    runs: samples.map((s) => ({
      ...s.frames,
      longTasks: s.longTasks,
      longTaskTotalMs: s.longTaskTotalMs,
    })),
  });
  return combined;
}

/**
 * Measures idle running animations and Electron CPU usage at rest. Waits for post-interaction
 * housekeeping to settle, then takes the median of three consecutive quiet windows (matching
 * `measureMotionMomentMedian`) so a single transient GC burst does not mask sustained idle CPU.
 */
export async function measureIdleCpuAndLoops(
  app: ElectronApplication,
  window: Page,
): Promise<{ activeAnimations: number; totalCpuPercent: number; byType: Record<string, number> }> {
  await window.waitForTimeout(1500);
  await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics());
  const samples: Array<{
    activeAnimations: number;
    totalCpuPercent: number;
    byType: Record<string, number>;
  }> = [];
  for (let i = 0; i < 3; i++) {
    await window.waitForTimeout(1500);
    const metrics = await app.evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().map((m) => ({
        type: m.type,
        name: m.name ?? "",
        cpu: Math.round((m.cpu.percentCPUUsage ?? 0) * 100) / 100,
      })),
    );
    const activeAnimations = await window.evaluate(
      () => document.getAnimations().filter((a) => a.playState === "running").length,
    );
    const byType: Record<string, number> = {};
    let totalCpuPercent = 0;
    for (const m of metrics) {
      const key = m.type === "Utility" && m.name ? `Utility:${m.name}` : m.type;
      byType[key] = Math.round(((byType[key] ?? 0) + m.cpu) * 100) / 100;
      totalCpuPercent += m.cpu;
    }
    samples.push({
      activeAnimations,
      totalCpuPercent: Math.round(totalCpuPercent * 100) / 100,
      byType,
    });
  }
  const sorted = [...samples].sort((a, b) => a.totalCpuPercent - b.totalCpuPercent);
  const median = sorted[Math.floor(sorted.length / 2)] ?? samples[0];
  return {
    activeAnimations: Math.max(...samples.map((s) => s.activeAnimations)),
    totalCpuPercent: median?.totalCpuPercent ?? 0,
    byType: median?.byType ?? {},
  };
}

/** Records structured stress metrics to test-results/stress-note/metrics.json. */
export function recordMetric(key: string, data: Record<string, unknown>): void {
  mkdirSync(STRESS_OUT, { recursive: true });
  const file = join(STRESS_OUT, "metrics.json");
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    all = {};
  }
  all[key] = { ...data, recordedAt: new Date().toISOString() };
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
}
