import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { migrate, openDatabase } from "../../src/core/storage";
import { ensureWorkspace } from "../../src/core/workspace";
import { motionSettled, setWindowSize } from "../app";

export const STRESS_ROOT = resolve(__dirname, "../../test-results/stress-window");
export const STILLS_DIR = join(STRESS_ROOT, "stills");
export const TMP_ROOT = join(STRESS_ROOT, "tmp");

export interface StillRecord {
  id: string;
  file: string;
  caseId: string;
  screen: string;
  state: string;
  width: number;
  height: number;
  language: "en" | "zh-CN";
  theme: "light" | "dark";
  notes: string;
}

export interface MotionRecord {
  moment: string;
  scale: "small" | "stress";
  animations: Array<{
    target: string;
    duration: number | string;
    easing: string;
    properties: string[];
  }>;
  layoutProps: string[];
  frames: number;
  p95Ms: number;
  maxDeltaMs: number;
  droppedFrames: number;
  longTasks: number;
  longTaskTotalMs: number;
  durationMs: number;
}

export interface MotionMomentSummaryRow {
  moment: string;
  scale: string;
  p95Ms: number;
  maxMs: number;
  droppedFrames: number;
  longTasks: number;
  longTaskTotalMs: number;
}

/**
 * GitHub's hosted macOS VM drives `requestAnimationFrame` from a virtual display that steps to
 * 33.3 ms (30 Hz) even with zero animations (#4262). Under CI, display-clock bounds are recorded
 * rather than failed; off CI on a real Mac display every strict frame bound runs unchanged.
 */
export function isHostedVirtualDisplay(): boolean {
  return process.env.CI === "true";
}

/** Runs display-clock frame assertions on real displays; skips them on hosted virtual displays. */
export function assertDisplayFrameBudget(assertFn: () => void): void {
  if (isHostedVirtualDisplay()) return;
  assertFn();
}

/** Appends a per-moment motion metrics table to `GITHUB_STEP_SUMMARY` when running in Actions. */
export function recordMotionMetricsSummary(title: string, rows: MotionMomentSummaryRow[]): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath || rows.length === 0) return;
  const header = [
    "",
    `### ${title}`,
    "",
    "| Moment | Scale | p95 (ms) | Max (ms) | Frames >32ms | Long tasks | Long task total (ms) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  const body = rows.map(
    (r) =>
      `| ${r.moment} | ${r.scale} | ${r.p95Ms} | ${r.maxMs} | ${r.droppedFrames} | ${r.longTasks} | ${r.longTaskTotalMs} |`,
  );
  appendFileSync(summaryPath, `${[...header, ...body, ""].join("\n")}\n`, "utf8");
}

export interface CaseMetric {
  id: string;
  name: string;
  status: "pass" | "fail" | "defect";
  elapsedMs: number;
  memoryMb: number;
  summary: string;
  defects: string[];
  queryLatenciesMs?: Record<string, number>;
}

/** Appends a per-query palette latency table (last key to visible results) to `GITHUB_STEP_SUMMARY`. */
export function recordQueryLatencySummary(
  title: string,
  latenciesMs: Record<string, number>,
): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  const entries = Object.entries(latenciesMs);
  if (entries.length === 0) return;
  const header = ["", `### ${title}`, "", "| Query | Last key to results (ms) |", "| --- | ---: |"];
  const body = entries.map(([query, ms]) => `| ${query} | ${ms} |`);
  appendFileSync(summaryPath, `${[...header, ...body, ""].join("\n")}\n`, "utf8");
}

export async function createWorktreeTempDir(prefix: string): Promise<string> {
  const base = tmpdir();
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, `incarnamind-${prefix}-`));
}

export async function removeWorktreeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}

export async function totalAppMemoryMb(app: ElectronApplication): Promise<number> {
  const metrics = await app.evaluate(({ app: electron }) => electron.getAppMetrics());
  const totalKb = metrics.reduce((sum, proc) => sum + proc.memory.workingSetSize, 0);
  return Math.round((totalKb / 1024) * 10) / 10;
}

export async function captureStill(
  app: ElectronApplication,
  window: Page,
  stills: StillRecord[],
  meta: Omit<StillRecord, "file">,
): Promise<string> {
  await mkdir(STILLS_DIR, { recursive: true });
  await setWindowSize(app, window, meta.width, meta.height);
  await motionSettled(window);
  const file = `${meta.id}.png`;
  await window.screenshot({ path: join(STILLS_DIR, file), animations: "disabled" });
  stills.push({ ...meta, file });
  return join(STILLS_DIR, file);
}

const LAYOUT_PROPS = new Set([
  "width",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "top",
  "left",
  "right",
  "bottom",
  "margin",
  "marginTop",
  "marginLeft",
  "marginRight",
  "marginBottom",
  "padding",
  "paddingTop",
  "paddingLeft",
  "paddingRight",
  "paddingBottom",
  "flexBasis",
]);

/**
 * Probes animations and requestAnimationFrame frame deltas during an interaction.
 */
export async function measureMotionMoment(
  window: Page,
  moment: string,
  scale: "small" | "stress",
  action: () => Promise<void>,
  settleMs = 450,
): Promise<MotionRecord> {
  await window.evaluate(() => {
    const g = globalThis as unknown as {
      __motionProbe?: {
        running: boolean;
        deltas: number[];
        last: number;
        longTasks: number;
        longTaskTotalMs: number;
        observer: PerformanceObserver | null;
        seen: Map<
          Animation,
          { target: string; duration: number | string; easing: string; properties: string[] }
        >;
      };
    };
    const seen = new Map<
      Animation,
      { target: string; duration: number | string; easing: string; properties: string[] }
    >();
    const state = {
      running: true,
      deltas: [] as number[],
      last: performance.now(),
      longTasks: 0,
      longTaskTotalMs: 0,
      observer: null as PerformanceObserver | null,
      seen,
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
    g.__motionProbe = state;
    const sample = (now: number) => {
      if (!state.running) return;
      state.deltas.push(now - state.last);
      state.last = now;
      for (const anim of document.getAnimations()) {
        if (seen.has(anim)) continue;
        const effect = anim.effect as KeyframeEffect | null;
        const el = effect?.target as HTMLElement | null;
        const target = el
          ? `${el.tagName.toLowerCase()}${el.dataset.testid ? `[data-testid="${el.dataset.testid}"]` : el.className ? `.${String(el.className).split(" ")[0]}` : ""}`
          : "unknown";
        const timing = effect?.getTiming();
        const frames = effect?.getKeyframes?.() ?? [];
        const props = new Set<string>();
        for (const frame of frames) {
          for (const key of Object.keys(frame)) {
            if (!["offset", "computedOffset", "easing", "composite"].includes(key)) {
              props.add(key);
            }
          }
        }
        const rawDuration = timing?.duration ?? 0;
        seen.set(anim, {
          target,
          duration:
            typeof rawDuration === "number" || typeof rawDuration === "string"
              ? rawDuration
              : String(rawDuration),
          easing: timing?.easing ?? "linear",
          properties: [...props],
        });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

  const t0 = Date.now();
  await action();
  await window.waitForTimeout(settleMs);
  const durationMs = Date.now() - t0;

  const result = await window.evaluate(() => {
    const g = globalThis as unknown as {
      __motionProbe?: {
        running: boolean;
        deltas: number[];
        longTasks: number;
        longTaskTotalMs: number;
        observer: PerformanceObserver | null;
        seen: Map<
          Animation,
          { target: string; duration: number | string; easing: string; properties: string[] }
        >;
      };
    };
    const probe = g.__motionProbe;
    if (!probe) return { deltas: [], animations: [], longTasks: 0, longTaskTotalMs: 0 };
    probe.running = false;
    probe.observer?.disconnect();
    return {
      deltas: probe.deltas,
      animations: [...probe.seen.values()],
      longTasks: probe.longTasks,
      longTaskTotalMs: Math.round(probe.longTaskTotalMs * 10) / 10,
    };
  });

  const sorted = [...result.deltas].sort((a, b) => a - b);
  const p95Ms =
    sorted.length > 0
      ? Math.round(
          (sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))] ?? 0) * 10,
        ) / 10
      : 0;
  const maxDeltaMs =
    result.deltas.length > 0 ? Math.round(Math.max(...result.deltas) * 10) / 10 : 0;
  const droppedFrames = result.deltas.filter((d) => d > 32).length;
  const layoutProps = [
    ...new Set(result.animations.flatMap((a) => a.properties.filter((p) => LAYOUT_PROPS.has(p)))),
  ];
  return {
    moment,
    scale,
    animations: result.animations,
    layoutProps,
    frames: result.deltas.length,
    p95Ms,
    maxDeltaMs,
    droppedFrames,
    longTasks: result.longTasks,
    longTaskTotalMs: result.longTaskTotalMs,
    durationMs,
  };
}

/**
 * Runs a motion probe three times and returns the median dropped-frame count and
 * max frame delta (so transient OS scheduling jitter does not flake under load),
 * while taking the union of any layout-property animations across all runs.
 */
export async function measureMotionMedian(
  window: Page,
  moment: string,
  scale: "small" | "stress",
  action: () => Promise<void>,
  settleMs = 450,
  runs = 3,
): Promise<MotionRecord> {
  const samples: MotionRecord[] = [];
  for (let i = 0; i < runs; i++) {
    samples.push(await measureMotionMoment(window, moment, scale, action, settleMs));
  }
  const mid = Math.floor(samples.length / 2);
  const medianOf = (values: number[]) => [...values].sort((a, b) => a - b)[mid] ?? 0;
  const layoutProps = [...new Set(samples.flatMap((s) => s.layoutProps))];
  const last = samples.at(-1) ?? samples[0];
  if (!last) throw new Error(`No motion samples recorded for ${moment}`);
  return {
    ...last,
    layoutProps,
    p95Ms: medianOf(samples.map((s) => s.p95Ms)),
    droppedFrames: medianOf(samples.map((s) => s.droppedFrames)),
    maxDeltaMs: medianOf(samples.map((s) => s.maxDeltaMs)),
    longTasks: medianOf(samples.map((s) => s.longTasks)),
    longTaskTotalMs: medianOf(samples.map((s) => s.longTaskTotalMs)),
    durationMs: medianOf(samples.map((s) => s.durationMs)),
  };
}

/**
 * Checks whether any major container (including top-layer showModal dialogs and fixed overlays)
 * overflows beyond the viewport. Any selector listed in `requiredSelectors` fails if absent or hidden.
 */
export async function checkNoHorizontalOverflow(
  page: Page,
  requiredSelectors: string[] = [],
): Promise<string[]> {
  return page.evaluate((required) => {
    const issues: string[] = [];
    const vw = globalThis.innerWidth;
    const vh = globalThis.innerHeight;
    if (document.documentElement.scrollWidth > vw + 1) {
      issues.push(`documentElement scrollWidth ${document.documentElement.scrollWidth} > ${vw}`);
    }
    const defaults = [
      '[data-testid="sidebar"]',
      '[data-testid="home"]',
      '[data-testid="settings"]',
      '[data-testid="palette"]',
    ];
    const requiredSet = new Set(required);
    const selectors = [...new Set([...defaults, ...required])];
    for (const sel of selectors) {
      const el = document.querySelector<HTMLElement>(sel);
      const hiddenByAncestor = el?.closest('[data-hidden="true"], [inert]') !== null;
      const visible =
        el !== null &&
        !hiddenByAncestor &&
        el.getClientRects().length > 0 &&
        (typeof el.checkVisibility !== "function" || el.checkVisibility());
      if (!visible) {
        if (requiredSet.has(sel)) {
          issues.push(`${sel} is absent or not visible`);
        }
        continue;
      }
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const isFixedOrDialog = style.position === "fixed" || el.tagName === "DIALOG";
      if (rect.left < -2 || rect.right > vw + 2) {
        issues.push(
          `${sel} horizontal bounds [${Math.round(rect.left)}, ${Math.round(rect.right)}] exceed viewport 0..${vw}`,
        );
      }
      if (isFixedOrDialog && (rect.top < -2 || rect.bottom > vh + 2)) {
        issues.push(
          `${sel} vertical bounds [${Math.round(rect.top)}, ${Math.round(rect.bottom)}] exceed viewport 0..${vh}`,
        );
      }
      if (
        el.scrollWidth > el.clientWidth + 2 &&
        style.overflowX !== "auto" &&
        style.overflowX !== "scroll"
      ) {
        issues.push(`${sel} scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`);
      }
    }
    return issues;
  }, requiredSelectors);
}

/**
 * Directly seeds folders, notes, documents, passages, and own-AI conversations into SQLite
 * so stress cases start fast (< 3 s) with realistic 40-folder / 60-conversation / 2,000-item profiles.
 */
export async function seedDatabase(
  dataDir: string,
  options: {
    folderCount?: number;
    noteCount?: number;
    documentCount?: number;
    conversationCount?: number;
    longNames?: boolean;
    keptInsideFolder?: boolean;
  },
): Promise<{
  folderIds: string[];
  noteIds: string[];
  documentIds: string[];
  conversationIds: string[];
}> {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  migrate(db);
  ensureWorkspace(db, () => new Date().toISOString());
  const baseMs = Date.now() - 10_000_000;
  const iso = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString();

  const folderIds: string[] = [];
  const noteIds: string[] = [];
  const documentIds: string[] = [];
  const conversationIds: string[] = [];

  db.exec("BEGIN");
  try {
    const folderCount = options.folderCount ?? 0;
    for (let i = 0; i < folderCount; i++) {
      const id = randomUUID();
      const name = options.longNames
        ? i % 2 === 0
          ? `Folder ${String(i + 1).padStart(2, "0")} — Quarterly Climate Adaptation & Municipal Infrastructure Review 2026`
          : `文件夹 ${String(i + 1).padStart(2, "0")} — 2026年度市政基础设施与气候韧性评估归档材料`
        : `Folder ${String(i + 1).padStart(2, "0")}`;
      const ts = iso(i * 10);
      const keepInside = options.keptInsideFolder && i === 1 ? 1 : 0;
      db.run(
        `INSERT INTO library_groups (id, name, description, keep_inside, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, name, `Description for folder ${i + 1}`, keepInside, ts, ts],
      );
      folderIds.push(id);
    }

    const noteCount = options.noteCount ?? 0;
    for (let i = 0; i < noteCount; i++) {
      const id = randomUUID();
      const title =
        options.longNames && i % 3 === 0
          ? `Note ${String(i + 1).padStart(3, "0")} — Longitudinal Synthesis of Coastal Tidal Patterns and Harbour Policy`
          : i % 5 === 0
            ? `研究笔记 ${String(i + 1).padStart(3, "0")}：城市热岛效应与绿地降温对比`
            : `Note ${String(i + 1).padStart(3, "0")} — Research summary on topic ${i + 1}`;
      const folderId = folderIds.length > 0 ? (folderIds[i % folderIds.length] ?? null) : null;
      const ts = iso(1000 + i * 5);
      db.run(
        `INSERT INTO minds (id, title, kind, folder_id, created_at, updated_at)
         VALUES (?, ?, 'mind', ?, ?, ?)`,
        [id, title, folderId, ts, ts],
      );
      db.run(`INSERT INTO mind_blocks_fts (rowid, text) VALUES (?, ?)`, [
        i + 1,
        `${title} keystone-note-${i + 1} 潮汐数据`,
      ]);
      noteIds.push(id);
    }

    const docCount = options.documentCount ?? 0;
    const kinds = ["pdf", "markdown", "text", "docx", "xlsx", "pptx"] as const;
    for (let i = 0; i < docCount; i++) {
      const id = randomUUID();
      const kind = kinds[i % kinds.length] ?? "pdf";
      const ext = kind === "markdown" ? "md" : kind === "text" ? "txt" : kind;
      const isZh = i % 4 === 0;
      const baseName = isZh
        ? `归档报告_${String(i + 1).padStart(4, "0")}_长三角绿色能源与港口物流监测.${ext}`
        : `Document_${String(i + 1).padStart(4, "0")}_Coastal_Hydrology_Dataset.${ext}`;
      const hash = createHash("sha256").update(`doc-${i}-${id}`).digest("hex");
      const folderId = folderIds.length > 0 ? (folderIds[i % folderIds.length] ?? null) : null;
      const ts = iso(5000 + i);
      db.run(
        `INSERT INTO documents (id, content_hash, name, title, kind, size, page_count, status, folder_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)`,
        [id, hash, baseName, baseName, kind, 4096 + i, 4, folderId, ts, ts],
      );
      if (options.keptInsideFolder && folderId !== null && folderId === folderIds[1]) {
        db.run(
          `INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at, filed_at)
           VALUES (?, ?, ?, 'user', 'classified', ?, 'seed', ?, ?, ?)`,
          [randomUUID(), id, folderId, hash, ts, ts, ts],
        );
      }
      db.run(`INSERT INTO document_names_fts (document_id, text) VALUES (?, ?)`, [id, baseName]);
      const passageText = isZh
        ? `第 ${i + 1} 份监测报告记录了港口潮汐变化与储能调度指标（编号 DOC-${i + 1}）。`
        : `Passage ${i + 1} documents coastal hydrology measurements and solar benchmark token ALPHA-${i + 1}.`;
      const seq = i + 1;
      db.run(
        `INSERT INTO passages (seq, id, document_id, position, page_from, page_to, window_from, window_to, text, created_at, updated_at)
         VALUES (?, ?, ?, 0, 1, 1, 0, 120, ?, ?, ?)`,
        [seq, randomUUID(), id, passageText, ts, ts],
      );
      db.run(`INSERT INTO passages_fts (rowid, text) VALUES (?, ?)`, [seq, passageText]);
      documentIds.push(id);
    }

    const convCount = options.conversationCount ?? 0;
    if (convCount > 0) {
      const pairingId = randomUUID();
      const pTs = iso(200);
      db.run(
        `INSERT INTO agent_pairings (id, name, folder_ids, client, created_at, updated_at)
         VALUES (?, 'Claude Code', '["all"]', 'claude-code', ?, ?)`,
        [pairingId, pTs, pTs],
      );

      const outcomes = ["running", "waiting", "answered"] as const;
      for (let i = 0; i < convCount; i++) {
        const convId = randomUUID();
        const mindId = noteIds[i % noteIds.length] ?? randomUUID();
        if (noteIds.length === 0) {
          db.run(
            `INSERT INTO minds (id, title, kind, folder_id, created_at, updated_at)
             VALUES (?, ?, 'mind', ?, ?, ?)`,
            [mindId, `Conv Note ${i + 1}`, null, pTs, pTs],
          );
          noteIds.push(mindId);
        }
        const outcome = outcomes[i % outcomes.length] ?? "answered";
        const title =
          i % 3 === 0
            ? `Conversation ${String(i + 1).padStart(2, "0")} [${outcome}] — Deep review of quarterly findings`
            : i % 3 === 1
              ? `对话 ${String(i + 1).padStart(2, "0")} [${outcome}] — 整理城市气候报告要点与引用核查`
              : `Thread ${String(i + 1).padStart(2, "0")} (${outcome})`;
        const ts = iso(9000 + i * 20);
        db.run(
          `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [convId, mindId, pairingId, `sess-${i + 1}`, title, ts, ts],
        );
        db.run(
          `INSERT INTO own_ai_turns (id, conversation_id, request, reply, outcome, mind_id, mind_title, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            convId,
            `Request ${i + 1}: summarize key findings`,
            outcome === "answered" ? `Completed summary for thread ${i + 1}.` : "",
            outcome,
            mindId,
            title,
            ts,
            ts,
          ],
        );
        db.run(
          `INSERT INTO own_ai_conversation_notes (id, conversation_id, mind_id, mind_title, touched_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [randomUUID(), convId, mindId, title, ts, ts, ts],
        );
        conversationIds.push(convId);
      }
    }

    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    db.close();
  }

  return { folderIds, noteIds, documentIds, conversationIds };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export const PARTS_DIR = join(STRESS_ROOT, "parts");

export async function savePart(
  partId: string,
  data: { stills: StillRecord[]; metrics: CaseMetric[]; motions: MotionRecord[] },
): Promise<void> {
  await mkdir(PARTS_DIR, { recursive: true });
  await writeFile(join(PARTS_DIR, `${partId}.json`), JSON.stringify(data, null, 2), "utf8");
}

export async function writeWindowIndexHtml(): Promise<string> {
  await mkdir(STRESS_ROOT, { recursive: true });
  const stills: StillRecord[] = [];
  const metrics: CaseMetric[] = [];
  const motions: MotionRecord[] = [];
  try {
    const files = (await readdir(PARTS_DIR)).filter((f) => f.endsWith(".json")).sort();
    for (const f of files) {
      const parsed = JSON.parse(await readFile(join(PARTS_DIR, f), "utf8")) as {
        stills?: StillRecord[];
        metrics?: CaseMetric[];
        motions?: MotionRecord[];
      };
      if (parsed.stills) stills.push(...parsed.stills);
      if (parsed.metrics) metrics.push(...parsed.metrics);
      if (parsed.motions) motions.push(...parsed.motions);
    }
  } catch {
    // No parts written yet.
  }
  const cards = stills
    .map(
      (s) => `
    <article class="card">
      <div class="shot">
        <a href="stills/${encodeURIComponent(s.file)}" target="_blank">
          <img src="stills/${encodeURIComponent(s.file)}" alt="${escapeHtml(s.id)}" loading="lazy" />
        </a>
      </div>
      <div class="meta">
        <h3>${escapeHtml(s.caseId)} · ${escapeHtml(s.screen)} (${escapeHtml(s.state)})</h3>
        <div class="badges">
          <span>${s.width}×${s.height}</span>
          <span>${escapeHtml(s.language)}</span>
          <span>${escapeHtml(s.theme)}</span>
        </div>
        <p>${escapeHtml(s.notes)}</p>
      </div>
    </article>`,
    )
    .join("\n");

  const metricRows = metrics
    .map(
      (m) => `
    <tr>
      <td>${escapeHtml(m.id)}</td>
      <td>${escapeHtml(m.name)}</td>
      <td class="status-${m.status}">${escapeHtml(m.status)}</td>
      <td>${(m.elapsedMs / 1000).toFixed(1)}s</td>
      <td>${m.memoryMb.toFixed(1)} MB</td>
      <td>${escapeHtml(m.summary)}</td>
      <td>${escapeHtml(m.defects.join("; ") || "None")}</td>
    </tr>`,
    )
    .join("\n");

  const motionRows = motions
    .map(
      (m) => `
    <tr>
      <td>${escapeHtml(m.moment)}</td>
      <td>${escapeHtml(m.scale)}</td>
      <td>${m.animations.length}</td>
      <td>${escapeHtml(m.animations.map((a) => `${a.target}: ${a.properties.join(",")} (${a.duration}ms ${a.easing})`).join(" | ") || "none")}</td>
      <td>${escapeHtml(m.layoutProps.join(", ") || "none")}</td>
      <td>${m.maxDeltaMs} ms</td>
      <td>${m.droppedFrames}</td>
    </tr>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>IncarnaMind #4226 — Window Around the Work Stress Pass</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; background: #f4f5f7; color: #1a1c20; }
  h1, h2 { margin: 20px 0 12px; }
  table { border-collapse: collapse; width: 100%; background: #fff; margin-bottom: 24px; font-size: 13px; }
  th, td { border: 1px solid #e2e5ea; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #f8f9fb; font-weight: 600; }
  .status-pass { color: #16794b; font-weight: 600; }
  .status-defect { color: #b45309; font-weight: 600; }
  .status-fail { color: #b91c1c; font-weight: 600; }
  .gallery { display: grid; grid-template-columns: 1fr; gap: 20px; }
  .card { display: grid; grid-template-columns: minmax(480px, 2fr) 1fr; gap: 16px; background: #fff; border: 1px solid #e2e5ea; border-radius: 10px; padding: 14px; }
  .shot img { width: 100%; height: auto; border: 1px solid #e2e5ea; border-radius: 6px; display: block; }
  .meta h3 { margin: 0 0 8px; font-size: 15px; }
  .badges { display: flex; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; }
  .badges span { background: #eef1f5; padding: 2px 8px; border-radius: 999px; font-size: 12px; }
  .meta p { margin: 0; font-size: 13px; line-height: 1.5; color: #3a3f47; }
</style>
</head>
<body>
  <h1>IncarnaMind #4226 — Fifth Area: Window Around the Work</h1>
  <h2>Case Results</h2>
  <table>
    <thead><tr><th>ID</th><th>Case</th><th>Status</th><th>Time</th><th>Memory</th><th>Summary</th><th>Defects</th></tr></thead>
    <tbody>${metricRows}</tbody>
  </table>
  <h2>Motion Measurements</h2>
  <table>
    <thead><tr><th>Moment</th><th>Scale</th><th>Animations</th><th>Targets & Properties</th><th>Layout Props</th><th>Max Frame Delta</th><th>Dropped (&gt;32ms)</th></tr></thead>
    <tbody>${motionRows}</tbody>
  </table>
  <h2>Whole-Window Stills (${stills.length})</h2>
  <section class="gallery">${cards}</section>
</body>
</html>`;
  const outPath = join(STRESS_ROOT, "index.html");
  await writeFile(outPath, html, "utf8");
  await writeFile(
    join(STRESS_ROOT, "results.json"),
    JSON.stringify({ metrics, motions, stills }, null, 2),
    "utf8",
  );
  return outPath;
}
