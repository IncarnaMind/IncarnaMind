import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { contractFile } from "../tests/helpers/wordLookFiles";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  focusSettled,
  frontMind,
  importWordFile,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  splitFromTabMenu,
  toggleConversationFromPageMenu,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/**
 * Real-window verification for streamed Note drafts (#4046 Part 2):
 * - Empty Note filling, citation stripping, ink-meta -> ink-answer, zero-jump landing
 * - Short sentence handles never on screen while a Note with a list and a table is written (#4153)
 * - Table arriving row-by-row with incomplete row holdback + 200-row real-window <50 ms frame guard
 * - 100,000-character real-window <50 ms frame guard + responsive Stop with zero leak to Note/export
 * - Straight-in paragraph rewrite + User editing inside the rewritten paragraph mid-stream
 * - Waiting mode on another User Note (struck original + accent underline in ink-meta)
 * - Scroll-follow, "Go to writing" / "前往正在写入处", and independent split-pane scroll-follow
 * - Word look, Page view, Zoom (container-query + window zoom), Light & Dark
 * - Six-state Light/Dark EN/ZH stills when INCARNAMIND_SCREENSHOTS is set
 */

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeStreamingDraft.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const scenarioPath = () => join(bin, "scenario.json");
const stepTo = (n: number) => writeFile(`${scenarioPath()}.step`, String(n));
const setScenario = async (scenario: Record<string, unknown>) => {
  await stepTo(0);
  await writeFile(scenarioPath(), JSON.stringify(scenario));
};

async function setTheme(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (appearance) => {
    document.documentElement.dataset.theme = appearance;
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  const expectedBg = theme === "dark" ? "rgb(30, 32, 36)" : "rgb(255, 255, 255)";
  await expect
    .poll(() => window.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe(expectedBg);
}

async function shot(window: Page, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.waitForTimeout(150);
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

async function shotAllVariants(
  app: ElectronApplication,
  window: Page,
  stateName: string,
  checkZh?: () => Promise<void>,
): Promise<void> {
  if (!process.env.INCARNAMIND_SCREENSHOTS) return;
  // Light EN (1440x900)
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);
  await setTheme(window, "light");
  await shot(window, `${stateName}-en-light`);
  // Dark EN (1440x900)
  await setTheme(window, "dark");
  await shot(window, `${stateName}-en-dark`);
  // Dark ZH (900x760)
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 760);
  if (checkZh) await checkZh();
  await shot(window, `${stateName}-zh-CN-dark`);
  // Light ZH (900x760)
  await setTheme(window, "light");
  await shot(window, `${stateName}-zh-CN-light`);
  // Restore EN Light 1440x900
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);
}

async function setupFolderAndAgent(
  window: Page,
  sentences = "North Harbor ferries carried 212,000 passengers across winter sailings.",
): Promise<{ folderId: string; documentId: string }> {
  const report = join(sources, "Harbour crossing log 2025.md");
  await writeFile(report, `# Harbour crossing log 2025\n\n${sentences}\n`);
  const made = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Harbour study", description: "" });
    await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const docs = await bridge.listDocuments();
    return { folderId: folder.id, documentId: docs[0]?.id ?? "" };
  }, report);
  await expectReadyDocuments(window, 1);
  return made;
}

async function openNote(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

async function sendAsk(window: Page, text: string): Promise<void> {
  const box = window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]');
  const input = box.getByTestId("note-ask-input");
  await pointAndClick(window, input);
  await window.keyboard.type(text);
  await window.keyboard.press("Enter");
}

interface TraceEvent {
  name?: string;
  cat?: string;
  ph?: string;
  pid?: number;
  tid?: number;
  ts?: number;
  dur?: number;
  tdur?: number;
  args?: Record<string, unknown>;
}

interface FrameCpuStats {
  frameCount: number;
  taskCount: number;
  maxTaskCpuMs: number;
  maxFrameCpuMs: number;
  p95FrameCpuMs: number;
  p50FrameCpuMs: number;
}

let frameBudgetSeq = 0;

/**
 * Measures the renderer main thread's actual CPU work per frame (`tdur` from CDP Tracing) while a
 * streamed draft is active, so the <50 ms bar catches real JS/layout/paint stalls without flaking
 * when parallel CI workers cause Linux CFS wall-clock preemption on software rendering (#1741).
 */
async function measureStreamedFrameBudget(
  window: Page,
  run: () => Promise<void>,
): Promise<FrameCpuStats> {
  const seq = ++frameBudgetSeq;
  const startMark = `draft-stream-start-${seq}`;
  const endMark = `draft-stream-end-${seq}`;
  const cdp = await window.context().newCDPSession(window);
  const events: TraceEvent[] = [];
  let doneResolve: (() => void) | null = null;
  const donePromise = new Promise<void>((resolve) => {
    doneResolve = resolve;
  });
  cdp.on("Tracing.dataCollected", (payload: { value?: TraceEvent[] }) => {
    if (Array.isArray(payload.value)) events.push(...payload.value);
  });
  cdp.on("Tracing.tracingComplete", () => doneResolve?.());

  await window.evaluate((markName) => {
    const state = {
      marked: false,
      observer: null as MutationObserver | null,
    };
    const check = () => {
      if (state.marked) return;
      if (document.querySelector('[data-testid="streamed-draft"]')) {
        state.marked = true;
        performance.mark(markName);
        state.observer?.disconnect();
      }
    };
    state.observer = new MutationObserver(check);
    state.observer.observe(document.body, { childList: true, subtree: true });
    check();
    (globalThis as unknown as { __draftMarkWatch?: typeof state }).__draftMarkWatch = state;
  }, startMark);

  await cdp.send("Tracing.start", {
    categories: "toplevel,cc,blink.user_timing",
    transferMode: "ReportEvents",
  });
  try {
    await run();
    await window.evaluate((markName) => {
      performance.mark(markName);
      const w = (
        globalThis as unknown as {
          __draftMarkWatch?: { observer: MutationObserver | null };
        }
      ).__draftMarkWatch;
      w?.observer?.disconnect();
    }, endMark);
  } finally {
    await cdp.send("Tracing.end");
    await donePromise;
    await cdp.detach();
  }

  const startEvent = events.find(
    (e) => e.name === startMark && typeof e.ts === "number" && typeof e.pid === "number",
  );
  const endEvent = events.find(
    (e) =>
      e.name === endMark &&
      typeof e.ts === "number" &&
      e.pid === startEvent?.pid &&
      e.tid === startEvent?.tid,
  );
  if (
    !startEvent ||
    !endEvent ||
    startEvent.ts === undefined ||
    endEvent.ts === undefined ||
    startEvent.pid === undefined ||
    startEvent.tid === undefined
  ) {
    return {
      frameCount: 0,
      taskCount: 0,
      maxTaskCpuMs: 0,
      maxFrameCpuMs: 0,
      p95FrameCpuMs: 0,
      p50FrameCpuMs: 0,
    };
  }

  const startTs = startEvent.ts;
  const endTs = endEvent.ts;
  const pid = startEvent.pid;
  const tid = startEvent.tid;

  const tasks = events
    .filter(
      (e): e is Required<Pick<TraceEvent, "ts" | "dur" | "tdur">> & TraceEvent =>
        e.pid === pid &&
        e.tid === tid &&
        e.ph === "X" &&
        e.name === "ThreadControllerImpl::RunTask" &&
        typeof e.ts === "number" &&
        typeof e.dur === "number" &&
        typeof e.tdur === "number" &&
        e.ts + e.dur >= startTs &&
        e.ts <= endTs,
    )
    .sort((a, b) => a.ts - b.ts);

  const frameEnds = events
    .filter(
      (e): e is Required<Pick<TraceEvent, "ts" | "dur">> & TraceEvent =>
        e.pid === pid &&
        e.tid === tid &&
        e.ph === "X" &&
        e.name === "ProxyMain::BeginMainFrame" &&
        typeof e.ts === "number" &&
        typeof e.dur === "number" &&
        e.ts + e.dur >= startTs &&
        e.ts <= endTs,
    )
    .map((e) => e.ts + e.dur)
    .sort((a, b) => a - b);

  const maxTaskCpuMs = tasks.reduce((max, t) => Math.max(max, t.tdur / 1000), 0);
  const frameTotals: number[] = [];
  let taskIdx = 0;
  for (const frameEnd of frameEnds) {
    let cpuUs = 0;
    while (taskIdx < tasks.length && (tasks[taskIdx]?.ts ?? Number.POSITIVE_INFINITY) <= frameEnd) {
      cpuUs += tasks[taskIdx]?.tdur ?? 0;
      taskIdx += 1;
    }
    frameTotals.push(cpuUs / 1000);
  }
  if (taskIdx < tasks.length) {
    let trailingUs = 0;
    while (taskIdx < tasks.length) {
      trailingUs += tasks[taskIdx]?.tdur ?? 0;
      taskIdx += 1;
    }
    frameTotals.push(trailingUs / 1000);
  }

  const sorted = [...frameTotals].sort((a, b) => a - b);
  const pick = (q: number) =>
    sorted.length === 0
      ? 0
      : (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0);
  return {
    frameCount: frameEnds.length,
    taskCount: tasks.length,
    maxTaskCpuMs,
    maxFrameCpuMs: sorted.length === 0 ? 0 : (sorted[sorted.length - 1] ?? 0),
    p95FrameCpuMs: pick(0.95),
    p50FrameCpuMs: pick(0.5),
  };
}

test("streams empty fill, table arrival, paragraph rewrite + user typing, landing, stop, and waiting mode (6 states in Light/Dark EN/ZH)", async () => {
  test.setTimeout(240_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_STREAM_SCENARIO_FILE: scenarioPath() },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await setTheme(window, "light");
    const { folderId, documentId } = await setupFolderAndAgent(window);

    // --- State 1: Empty Note filling + citation stripping + zero-jump landing ---
    const emptyId = await window.evaluate(async (fid) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.createMind({ title: "Winter ferry brief", folderId: fid })).id;
    }, folderId);
    await openNote(window, emptyId);

    const draftBodyPart1 =
      "# Winter crossings\n\nNorth Harbor ferries carried 212,000 passengers {{CITE}} across winter sailings [cite:pending";
    const draftBodyPart2 = "].\n\nMorning schedules stayed within five minutes of timetable.";
    const landedBody =
      "# Winter crossings\n\nNorth Harbor ferries carried 212,000 passengers {{CITE}} across winter sailings.\n\nMorning schedules stayed within five minutes of timetable.";

    await setScenario({
      citeDocId: documentId,
      citeQuote: "North Harbor ferries carried 212,000 passengers",
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶0+","text":"',
        },
        { emitJsonText: draftBodyPart1 },
        { gate: 1 },
        { emitJsonText: draftBodyPart2 },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "¶0+", text: landedBody }],
      reply: "Drafted the winter crossings brief.",
    });

    await sendAsk(window, "Draft the winter crossings brief");
    const draft = frontMind(window).getByTestId("streamed-draft");
    await expect(draft).toBeVisible({ timeout: 20_000 });
    await expect(draft).toContainText("North Harbor ferries carried 212,000 passengers");
    // Raw [cite:...] tokens never appear in draft ink.
    await expect(draft).not.toContainText("[cite:");
    // Screen-reader hygiene: aria-hidden="true", non-editable, zero aria-live.
    await expect(draft).toHaveAttribute("aria-hidden", "true");
    await expect(draft).toHaveAttribute("contenteditable", "false");
    expect(await draft.getAttribute("aria-live")).toBeNull();
    // Unsettled ink is ink-meta in Light (#656b74 = rgb(101, 107, 116)) with zero decorative motion.
    await expect(draft.locator("p").first()).toHaveCSS("color", "rgb(101, 107, 116)");
    const draftMotion = await draft.evaluate((el) => {
      const rootStyle = getComputedStyle(el);
      const p = el.querySelector("p");
      const pStyle = p ? getComputedStyle(p) : null;
      return {
        rootAnim: rootStyle.animationName,
        rootTrans: rootStyle.transitionDuration,
        pAnim: pStyle?.animationName ?? "",
        pTrans: pStyle?.transitionDuration ?? "",
      };
    });
    expect(draftMotion).toEqual({
      rootAnim: "none",
      rootTrans: "0s",
      pAnim: "none",
      pTrans: "0s",
    });
    // Under prefers-reduced-motion: reduce, streamed text still appears and lands identically (#4046).
    await window.emulateMedia({ reducedMotion: "reduce" });
    await expect(draft).toContainText("North Harbor ferries carried 212,000 passengers");
    await window.emulateMedia({ reducedMotion: "no-preference" });
    // Live line above input stays on "Writing the change".
    const pillText = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-pill-text"]',
    );
    await expect(pillText).toHaveText("Writing the change");

    await shotAllVariants(app, window, "01-empty-filling", async () => {
      await expect(pillText).toHaveText("正在写修改");
    });

    // Check dark ink-meta (#8e949d = rgb(142, 148, 157)) and back to light before landing.
    await setTheme(window, "dark");
    await expect(draft.locator("p").first()).toHaveCSS("color", "rgb(142, 148, 157)");
    await setTheme(window, "light");

    const beforeLandTop = await draft
      .locator("h1")
      .evaluate((el) => el.getBoundingClientRect().top);
    await stepTo(1);
    const pill = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-pill"]',
    );
    await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);
    const landedHeading = frontMind(window).locator("h1", { hasText: "Winter crossings" });
    await expect(landedHeading).toBeVisible();
    const afterLandTop = await landedHeading.evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(afterLandTop - beforeLandTop)).toBeLessThanOrEqual(4);
    await expect(frontMind(window)).toContainText("Morning schedules stayed within five minutes");

    // --- State 2: Table arriving row-by-row with incomplete row holdback ---
    const tableId = await writeNote(
      window,
      "Harbour crossings table",
      [{ text: "Summary of winter harbour crossings:" }],
      { folderId },
    );
    await openNote(window, tableId);

    const tableHeader = "| Terminal | Winter sailings | On-time rate |\n| --- | --- | --- |\n";
    const tableRowsComplete =
      "| North Harbor | 212,000 | 96% |\n| South Pier | 148,500 | 94% |\n| West Quay | 93,200 | 98% |\n";
    const tableLastRow = "| East Point | 64,100 | 95% |";

    await setScenario({
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1+","text":"',
        },
        { emitJsonText: `${tableHeader}| North Harbor |` },
        { gate: 1 },
        {
          emitJsonText: ` 212,000 | 96% |\n| South Pier | 148,500 | 94% |\n| West Quay | 93,200 | 98% |\n| East Point |`,
        },
        { gate: 2 },
        { emitJsonText: " 64,100 | 95% |" },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "¶1+", text: `${tableHeader}${tableRowsComplete}${tableLastRow}` }],
      reply: "Added the crossings table.",
    });

    await sendAsk(window, "Add a table of winter harbour crossings");
    const tableDraft = frontMind(window).getByTestId("streamed-draft");
    await expect(tableDraft.locator("table")).toBeVisible({ timeout: 20_000 });
    // Gate 1: partial first data row "| North Harbor |" MUST be held back until \n!
    await expect(tableDraft.locator("tbody tr")).toHaveCount(1);
    await expect(tableDraft).not.toContainText("North Harbor");

    await stepTo(1);
    // Gate 2: 3 complete rows rendered (+ header = 4 rows), partial 4th row "| East Point |" withheld!
    await expect(tableDraft.locator("tbody tr")).toHaveCount(4);
    await expect(tableDraft).toContainText("West Quay");
    await expect(tableDraft).not.toContainText("East Point");

    await shotAllVariants(app, window, "02-table-arriving");

    await stepTo(2);
    await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);
    await expect(frontMind(window).locator("tbody tr")).toHaveCount(5);
    await expect(frontMind(window)).toContainText("East Point");

    // --- State 2b: Full-width pipe (｜) Chinese table streams as a real table row-by-row (#4046) ---
    const fwTableId = await writeNote(
      window,
      "冬季港口航次表",
      [{ text: "各港口冬季航次统计：" }],
      { folderId },
    );
    await openNote(window, fwTableId);

    const fwHeader = "｜ 港口 ｜ 冬季航次 ｜ 准点率 ｜\n｜ --- ｜ --- ｜ --- ｜\n";
    const fwRowsComplete = "｜ 北港 ｜ 212,000 ｜ 96% ｜\n｜ 南港 ｜ 148,500 ｜ 94% ｜\n";
    const fwLastRow = "｜ 西码头 ｜ 93,200 ｜ 98% ｜";

    await setScenario({
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1+","text":"',
        },
        { emitJsonText: `${fwHeader}｜ 北港 ｜` },
        { gate: 1 },
        { emitJsonText: " 212,000 ｜ 96% ｜\n｜ 南港 ｜ 148,500 ｜ 94% ｜\n｜ 西码头 ｜" },
        { gate: 2 },
        { emitJsonText: " 93,200 ｜ 98% ｜" },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "¶1+", text: `${fwHeader}${fwRowsComplete}${fwLastRow}` }],
      reply: "已添加冬季港口航次表。",
    });

    await sendAsk(window, "添加一份冬季港口航次表");
    const fwDraft = frontMind(window).getByTestId("streamed-draft");
    await expect(fwDraft.locator("table")).toBeVisible({ timeout: 20_000 });
    await expect(fwDraft.locator("tbody tr")).toHaveCount(1);
    await expect(fwDraft).not.toContainText("北港");

    await stepTo(1);
    await expect(fwDraft.locator("tbody tr")).toHaveCount(3);
    await expect(fwDraft).toContainText("南港");
    await expect(fwDraft).not.toContainText("西码头");
    await shotAllVariants(app, window, "02b-fullwidth-table-arriving");

    const fwBeforeTop = await fwDraft
      .locator("table")
      .evaluate((el) => el.getBoundingClientRect().top);
    await stepTo(2);
    await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);
    await expect(frontMind(window).locator("tbody tr")).toHaveCount(4);
    await expect(frontMind(window)).toContainText("西码头");
    const fwAfterTop = await frontMind(window)
      .locator("table")
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(fwAfterTop - fwBeforeTop)).toBeLessThanOrEqual(4);

    // --- State 3, State 3b & State 4: Paragraph rewrite (straight-in, replacing in place) + Landing ---
    const oldFirstParagraph =
      "The 07:40 crossing left late three mornings in January while freight vans queued along the outer quay waiting for ramp clearance.";
    const secondParagraph = "Evening departures remained unaffected throughout the month.";
    const rewriteId = await writeNote(
      window,
      "Harbour schedule review",
      [{ text: oldFirstParagraph }, { text: secondParagraph }],
      { folderId },
    );
    await openNote(window, rewriteId);

    const p1Before = frontMind(window).locator(".mind-editor > p").nth(0);
    const p2Locator = frontMind(window).locator(".mind-editor > p", { hasText: secondParagraph });
    await expect(p1Before).toBeVisible();
    await expect(p2Locator).toBeVisible();
    const p1RectBefore = await p1Before.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, height: r.height };
    });
    const p2TopBefore = await p2Locator.evaluate((el) => el.getBoundingClientRect().top);
    // Old paragraph spans at least two lines so we can verify height reservation while short words arrive.
    expect(p1RectBefore.height).toBeGreaterThanOrEqual(40);

    const replacementPart1 = "The 07:40 crossing ran eight minutes behind schedule";
    const replacementPart2 =
      " on three January mornings while freight vans finished boarding on the single ramp, holding the 08:15 turnaround at the outer berth and keeping foot passengers under the north shelter until deck crews cleared the loading lane.";
    const replacementPart3 = " Normal service resumed by midday.";
    await setScenario({
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1","text":"',
        },
        { emitJsonText: replacementPart1 },
        { gate: 1 },
        { emitJsonText: replacementPart2 },
        { gate: 2 },
        { emitJsonText: replacementPart3 },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "¶1", text: replacementPart1 + replacementPart2 + replacementPart3 }],
      reply: "Tightened the first paragraph.",
    });

    await sendAsk(window, "Tighten the first paragraph");
    const rewriteDraft = frontMind(window).getByTestId("streamed-draft");
    await expect(rewriteDraft).toContainText(replacementPart1, { timeout: 20_000 });
    // Straight-in replacement takes the old paragraph's place: old paragraph is hidden, never dimmed beside it.
    const replacedOld = frontMind(window).getByTestId("streamed-draft-replaced");
    await expect(replacedOld).toHaveCount(1);
    await expect(replacedOld).toBeHidden();
    await expect(replacedOld).toHaveAttribute("aria-hidden", "true");
    await expect(frontMind(window).locator(".mind-rewriting")).toHaveCount(0);

    // Drawn block keeps at least the old paragraph's height so the following paragraph does not move.
    const draftRectShort = await rewriteDraft.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, height: r.height };
    });
    const p2TopDuringShort = await p2Locator.evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(draftRectShort.top - p1RectBefore.top)).toBeLessThanOrEqual(2);
    expect(draftRectShort.height).toBeGreaterThanOrEqual(p1RectBefore.height - 1);
    expect(Math.abs(p2TopDuringShort - p2TopBefore)).toBeLessThanOrEqual(2);

    // Old paragraph is not selectable into a copy during the draft.
    await pointAndClick(window, p2Locator);
    await focusSettled(window, frontMind(window).getByTestId("mind-editor"));
    await window.keyboard.press("ControlOrMeta+a");
    const copiedDuringDraft = await frontMind(window)
      .getByTestId("mind-editor")
      .evaluate((editorEl) => {
        const domSelection = document.getSelection()?.toString() ?? "";
        const data = new DataTransfer();
        const event = new ClipboardEvent("copy", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        });
        editorEl.dispatchEvent(event);
        return {
          text: data.getData("text/plain"),
          html: data.getData("text/html"),
          domSelection,
        };
      });
    expect(copiedDuringDraft.text).toContain(secondParagraph);
    expect(copiedDuringDraft.text).not.toContain("queued along the outer quay");
    expect(copiedDuringDraft.text).not.toContain("eight minutes behind schedule");
    expect(copiedDuringDraft.html).not.toContain("queued along the outer quay");
    expect(copiedDuringDraft.domSelection).not.toContain("queued along the outer quay");
    // Collapse the selection and return focus to the ask box so no selection highlight lingers in stills.
    await window.keyboard.press("ArrowRight");
    await pointAndClick(
      window,
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]'),
    );

    await shotAllVariants(app, window, "03-paragraph-rewrite");

    // Gate 2: replacement outgrows the old paragraph's height -> following paragraph moves down smoothly.
    await stepTo(1);
    await expect(rewriteDraft).toContainText("deck crews cleared the loading lane", {
      timeout: 20_000,
    });
    await expect(replacedOld).toBeHidden();
    const draftRectLonger = await rewriteDraft.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, height: r.height };
    });
    const p2TopDuringLonger = await p2Locator.evaluate((el) => el.getBoundingClientRect().top);
    expect(draftRectLonger.height).toBeGreaterThan(p1RectBefore.height + 15);
    expect(p2TopDuringLonger).toBeGreaterThan(p2TopBefore + 15);

    await shotAllVariants(app, window, "03b-paragraph-rewrite-longer");

    await stepTo(2);
    await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);
    await expect(frontMind(window).getByTestId("streamed-draft-replaced")).toHaveCount(0);
    await expect(frontMind(window)).toContainText(
      replacementPart1 + replacementPart2 + replacementPart3,
    );
    await expect(frontMind(window)).toContainText(secondParagraph);

    await shotAllVariants(app, window, "04-landing");

    // --- State 5: Stop mid-write restores the old paragraph and conversation reports the stop ---
    const p2TopBeforeStop = await p2Locator.evaluate((el) => el.getBoundingClientRect().top);
    await setScenario({
      skipLand: true,
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1","text":"',
        },
        { emitJsonText: "Draft rewrite that the user decides to stop before landing." },
        { gate: 1 },
      ],
      changes: [],
    });

    await sendAsk(window, "Shorten the first paragraph");
    await expect(frontMind(window).getByTestId("streamed-draft")).toContainText(
      "Draft rewrite that the user decides to stop",
      { timeout: 20_000 },
    );
    await expect(frontMind(window).getByTestId("streamed-draft-replaced")).toBeHidden();
    const p2TopDuringStop = await p2Locator.evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(p2TopDuringStop - p2TopBeforeStop)).toBeLessThanOrEqual(2);

    const stopBtn = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-stop"]',
    );
    await pointAndClick(window, stopBtn);
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0, {
      timeout: 5_000,
    });
    await expect(frontMind(window).getByTestId("streamed-draft-replaced")).toHaveCount(0);
    await expect(frontMind(window)).not.toContainText("Draft rewrite that the user decides");
    await expect(frontMind(window)).toContainText("Normal service resumed by midday.");
    const p2TopAfterStop = await p2Locator.evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(p2TopAfterStop - p2TopBeforeStop)).toBeLessThanOrEqual(2);

    // Open the conversation so the stopped line is verified and shown in still 05.
    const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, focusedGroup.getByTestId("note-ask-handle-toggle"));
    const panel = focusedGroup.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("note-column-interrupted")).toHaveText("Stopped.", {
      timeout: 10_000,
    });
    await expect(panel.getByTestId("note-column-steps-toggle").last()).toHaveText(
      /^Stopped after \d+s$/,
    );

    await shotAllVariants(app, window, "05-stop-mid-write", async () => {
      await expect(panel.getByTestId("note-column-interrupted")).toHaveText("已停止。");
    });

    // Fold the conversation before continuing.
    await toggleConversationFromPageMenu(window, focusedGroup);
    await expect(panel).toHaveCount(0);

    // --- State 6: Waiting mode (streaming into another User-authored Note) ---
    const otherId = await writeNote(
      window,
      "Harbour budget note",
      [
        { text: "Ramp maintenance budget stands at $140,000 for 2025." },
        { text: "Reserve funds cover winter de-icing equipment." },
      ],
      { folderId },
    );
    // Open Note B in a split beside Note A so Note B is visible while asking from Note A.
    await openNote(window, otherId);
    await splitFromTabMenu(window);
    // Focus left pane and open Note A (rewriteId) to ask from Note A into Note B (otherId).
    const leftGroup = window.getByTestId("tab-group").first();
    await pointAndClick(window, leftGroup);
    await openNote(window, rewriteId);

    const waitingText1 = "Ramp maintenance budget stands at $165,000 after adding weekend overtime";
    const waitingText2 = " for the winter berth inspection crew.";
    await setScenario({
      targetMindId: otherId,
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1","text":"',
        },
        { emitJsonText: waitingText1 },
        { gate: 1 },
        { emitJsonText: waitingText2 },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "¶1", text: waitingText1 + waitingText2 }],
      reply: "Proposed the budget update in Harbour budget note.",
    });

    await sendAsk(window, "Update the ramp maintenance budget in Harbour budget note");
    const otherPane = window.locator(`[data-testid="mind-pane"][data-mind-id="${otherId}"]`).last();
    const waitingDraft = otherPane.getByTestId("streamed-draft");
    await expect(waitingDraft).toContainText(waitingText1, { timeout: 20_000 });
    await expect(waitingDraft).toHaveAttribute("data-draft-mode", "waiting");
    await expect(waitingDraft).toHaveClass(/proposal-node--insert/);
    await expect(waitingDraft).toHaveClass(/mind-streamed-draft--waiting/);
    await expect(otherPane.getByTestId("streamed-draft-delete")).toHaveClass(
      /proposal-node--delete/,
    );

    await shotAllVariants(app, window, "06-waiting-mode", async () => {
      // At 900px width split groups merge into one strip: switch to the target Note tab so the
      // waiting-mode draft is in front for the Chinese stills too.
      const targetTab = window.locator('[role="tab"]', { hasText: "Harbour budget note" }).first();
      await pointAndClick(window, targetTab);
      await expect(otherPane.getByTestId("streamed-draft")).toBeVisible();
    });
    if (process.env.INCARNAMIND_SCREENSHOTS) {
      await pointAndClick(
        window,
        leftGroup.locator('[role="tab"]', { hasText: "Harbour schedule review" }).first(),
      );
    }

    await stepTo(1);
    await expect(leftGroup.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 20_000,
    });
    await expect(otherPane.getByTestId("streamed-draft")).toHaveCount(0);
    await expect(otherPane.locator("del.proposal-delete")).toContainText("$140,000 for 2025");
    await expect(otherPane.locator("ins.proposal-insert")).toContainText(
      "$165,000 after adding weekend overtime for the winter berth inspection crew",
    );

    // Stale version sent up front never draws a draft or hides the target paragraph (#4107).
    await openNote(window, rewriteId);
    const leftMind = frontMind(window);
    const p1TextBeforeStale = replacementPart1 + replacementPart2 + replacementPart3;
    await window.evaluate((id) => {
      const watch = {
        sawDraft: false,
        sawReplaced: false,
        sawHidden: false,
        sawRefusedText: false,
        observer: null as MutationObserver | null,
      };
      const check = () => {
        const pane = document.querySelector(`[data-testid="mind-pane"][data-mind-id="${id}"]`);
        if (!pane) return;
        if (pane.querySelector('[data-testid="streamed-draft"]')) watch.sawDraft = true;
        if (pane.querySelector('[data-testid="streamed-draft-replaced"]')) watch.sawReplaced = true;
        const firstP = pane.querySelector(".mind-editor > p");
        if (
          firstP &&
          (firstP.getAttribute("aria-hidden") === "true" ||
            getComputedStyle(firstP).display === "none")
        ) {
          watch.sawHidden = true;
        }
        if ((pane.textContent ?? "").includes("Refused replacement")) watch.sawRefusedText = true;
      };
      watch.observer = new MutationObserver(check);
      watch.observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      check();
      (globalThis as unknown as { __staleDraftWatch?: typeof watch }).__staleDraftWatch = watch;
    }, rewriteId);
    await setScenario({
      readFirst: false,
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1","text":"',
        },
        { emitJsonText: "Refused replacement that must disappear on conflict." },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "¶1", text: "Refused replacement that must disappear on conflict." }],
      reply: "Skipped stale replacement.",
    });
    await sendAsk(window, "Reword the first paragraph with a stale version");
    const landedPill = leftGroup.locator('[data-testid="note-ask-pill"][data-state="landed"]');
    await expect(landedPill).toContainText("Skipped stale replacement.", { timeout: 20_000 });
    const staleObserved = await window.evaluate(() => {
      const w = (
        globalThis as unknown as {
          __staleDraftWatch?: {
            sawDraft: boolean;
            sawReplaced: boolean;
            sawHidden: boolean;
            sawRefusedText: boolean;
            observer: MutationObserver | null;
          };
        }
      ).__staleDraftWatch;
      w?.observer?.disconnect();
      return {
        sawDraft: w?.sawDraft ?? false,
        sawReplaced: w?.sawReplaced ?? false,
        sawHidden: w?.sawHidden ?? false,
        sawRefusedText: w?.sawRefusedText ?? false,
      };
    });
    expect(staleObserved).toEqual({
      sawDraft: false,
      sawReplaced: false,
      sawHidden: false,
      sawRefusedText: false,
    });
    await expect(leftMind.getByTestId("streamed-draft")).toHaveCount(0);
    await expect(leftMind.getByTestId("streamed-draft-replaced")).toHaveCount(0);
    await expect(leftMind.locator(".mind-editor > p").nth(0)).toHaveText(p1TextBeforeStale);
    await expect(leftMind).not.toContainText("Refused replacement");

    // Refusal after a concurrent Note change restores the hidden straight-in replaced paragraph intact.
    await setScenario({
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1","text":"',
        },
        { emitJsonText: "Replacement that must disappear when the note changes." },
        { gate: 1 },
        { emit: '"}]}' },
      ],
      changes: [
        { paragraph: "¶1", text: "Replacement that must disappear when the note changes." },
      ],
      reply: "Skipped conflicted replacement.",
    });
    await sendAsk(window, "Reword the first paragraph before a concurrent edit");
    await expect(leftMind.getByTestId("streamed-draft")).toContainText(
      "Replacement that must disappear when the note changes.",
      { timeout: 20_000 },
    );
    await expect(leftMind.getByTestId("streamed-draft-replaced")).toBeHidden();
    const leftP2 = leftMind.locator(".mind-editor > p", { hasText: secondParagraph });
    await pointAndClick(window, leftP2);
    await focusSettled(window, leftMind.getByTestId("mind-editor"));
    await window.keyboard.press("End");
    await window.keyboard.type(" Revised.");
    await expect(leftP2).toContainText("Revised.");
    await expect(leftMind.getByTestId("streamed-draft-replaced")).toBeHidden();
    await stepTo(1);
    await expect(landedPill).toContainText("Skipped conflicted replacement.", { timeout: 20_000 });
    await expect(leftMind.getByTestId("streamed-draft")).toHaveCount(0);
    await expect(leftMind.getByTestId("streamed-draft-replaced")).toHaveCount(0);
    await expect(leftMind.locator(".mind-editor > p").nth(0)).toBeVisible();
    await expect(leftMind.locator(".mind-editor > p").nth(0)).toHaveText(p1TextBeforeStale);
    await expect(leftMind).toContainText("Revised.");
    await expect(leftMind).not.toContainText("Replacement that must disappear");

    // Cases 3 & 11: removal in straight-in mode keeps the dimmed .mind-rewriting look; editing it
    // mid-stream clears the look at once, as the removal can't land any more (#4392), keeps
    // caret/edit intact and refuses the stale removal cleanly.
    await setScenario({
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶2","remove":true}',
        },
        { gate: 1 },
        { emit: "]}" },
      ],
      changes: [{ paragraph: "¶2", remove: true }],
      reply: "Skipped stale removal.",
    });
    await sendAsk(window, "Remove the second paragraph");
    const dimmedRemove = leftMind.locator(".mind-rewriting").first();
    await expect(dimmedRemove).toBeVisible({ timeout: 20_000 });
    await expect(leftMind.getByTestId("streamed-draft")).toHaveCount(0);
    await expect(leftMind.getByTestId("streamed-draft-replaced")).toHaveCount(0);
    await pointAndClick(window, dimmedRemove);
    await focusSettled(window, leftMind.getByTestId("mind-editor"));
    await window.keyboard.press("End");
    await window.keyboard.type(" Checked.");
    await expect(leftP2).toContainText("Checked.");
    await expect(leftMind.locator(".mind-rewriting")).toHaveCount(0);
    await stepTo(1);
    await expect(landedPill).toContainText("Skipped stale removal.", { timeout: 20_000 });
    await expect(leftMind.locator(".mind-rewriting")).toHaveCount(0);
    await expect(leftP2).toContainText("Checked.");
  } finally {
    await app.close();
  }
});

test("never shows a raw sentence handle while a Note with a list and a table is written", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_STREAM_SCENARIO_FILE: scenarioPath() },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const { folderId, documentId } = await setupFolderAndAgent(
      window,
      "North Harbor ferries carried 212,000 passengers. South Pier ferries carried 148,500 passengers. West Quay ferries carried 93,200 passengers.",
    );
    const noteId = await window.evaluate(async (fid) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.createMind({ title: "Crossings by terminal", folderId: fid })).id;
    }, folderId);
    await openNote(window, noteId);

    // The text as written, cut where the draft is looked at: inside a handle list, then a row.
    const opening =
      "## Winter crossings {{H1}}\n\nNorth Harbor ferries carried 212,000 passengers {{H1}}. The other terminals carried fewer {{LIST.start}}";
    const middle =
      "{{LIST.rest}}.\n\n- North Harbor led {{H1}}\n- {{H2}} South Pier followed\n\n| Terminal | Passengers {{H1}} |\n| --- | --- |\n| North Harbor | 212,000 {{H1}} |\n| South Pier | 148,500 {{H2}} |\n\nWest Quay was quietest {{H3.start}}";
    const ending = "{{H3.rest}}.";
    await setScenario({
      handleDocId: documentId,
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶0+","text":"',
        },
        { emitJsonText: opening },
        { gate: 1 },
        { emitJsonText: middle },
        { gate: 2 },
        { emitJsonText: ending },
        { emit: '"}]}' },
        { gate: 3 },
      ],
      changes: [{ paragraph: "¶0+", text: opening + middle + ending }],
      reply: "Added the crossings by terminal.",
    });

    // Every text the draft ever held, not only what is there when an assertion looks.
    await window.evaluate(() => {
      const shown: string[] = [];
      (globalThis as unknown as { __draftHandles: string[] }).__draftHandles = shown;
      new MutationObserver(() => {
        for (const each of document.querySelectorAll('[data-testid="streamed-draft"]')) {
          const text = each.textContent ?? "";
          if (/\[:/.test(text)) shown.push(text);
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const rawShown = () =>
      window.evaluate(() => (globalThis as unknown as { __draftHandles: string[] }).__draftHandles);

    await sendAsk(window, "Add the crossings by terminal");
    const draft = frontMind(window).getByTestId("streamed-draft");
    await expect(draft).toContainText("The other terminals carried fewer", { timeout: 20_000 });
    await expect(draft.locator("p")).toHaveText(
      "North Harbor ferries carried 212,000 passengers. The other terminals carried fewer",
    );
    await expect(draft.locator("h2")).toHaveText("Winter crossings");

    await stepTo(1);
    await expect(draft).toContainText("West Quay was quietest", { timeout: 20_000 });
    await expect(draft.locator("li")).toHaveText(["North Harbor led", "South Pier followed"]);
    await expect(draft.locator("th, td")).toHaveText([
      "Terminal",
      "Passengers",
      "North Harbor",
      "212,000",
      "South Pier",
      "148,500",
    ]);
    await expect(draft).not.toContainText("[:");
    await shot(window, "07-handles-hidden");

    await stepTo(2);
    await expect(draft).toContainText("West Quay was quietest.", { timeout: 20_000 });
    expect(await rawShown()).toEqual([]);

    await stepTo(3);
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0, {
      timeout: 20_000,
    });
    const editor = frontMind(window).locator(".mind-editor");
    await expect(editor.locator("td").getByTestId("citation")).toHaveCount(2);
    await expect(editor).not.toContainText("[:");
    await shot(window, "07-handles-landed");
    expect(await rawShown()).toEqual([]);
  } finally {
    await app.close();
  }
});

test("meets real-window <50 ms frame bar on 200-row table and 100K-char write + responsive Stop, scroll-follow, and split-pane isolation (Cases 4, 5, 8, 15, 16, 17)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_STREAM_SCENARIO_FILE: scenarioPath() },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const { folderId } = await setupFolderAndAgent(window);

    // --- 200-row table real-window frame cost guard ---
    const tblNoteId = await writeNote(window, "Two hundred ports", [{ text: "Port log:" }], {
      folderId,
    });
    await openNote(window, tblNoteId);

    const header = "| Port | Crossings | Status |\n| --- | --- | --- |\n";
    const full200 = [
      header.trimEnd(),
      ...Array.from(
        { length: 200 },
        (_, idx) =>
          `| Port ${idx + 1} | ${((idx + 1) * 17).toLocaleString("en-US")} | ${(idx + 1) % 2 === 0 ? "On time" : "5m delay"} |`,
      ),
    ].join("\n");

    await setScenario({
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶1+","text":"',
        },
        { emitJsonText: header },
        { burst: { kind: "tableRows", count: 200, delayMs: 2 } },
        { gate: 1 },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "¶1+", text: full200 }],
      reply: "Added all 200 port rows.",
    });

    const tableFrames = await measureStreamedFrameBudget(window, async () => {
      await sendAsk(window, "Add all 200 port rows");
      const draft = frontMind(window).getByTestId("streamed-draft");
      await expect(draft.locator("tbody tr")).toHaveCount(201, { timeout: 30_000 });
    });
    console.log(
      `[4046-cost] 200-row table real-window CPU: frames=${tableFrames.frameCount} tasks=${tableFrames.taskCount} p50=${tableFrames.p50FrameCpuMs.toFixed(1)}ms p95=${tableFrames.p95FrameCpuMs.toFixed(1)}ms maxTask=${tableFrames.maxTaskCpuMs.toFixed(1)}ms maxFrame=${tableFrames.maxFrameCpuMs.toFixed(1)}ms`,
    );
    expect(tableFrames.frameCount).toBeGreaterThan(5);
    expect(tableFrames.taskCount).toBeGreaterThan(5);
    expect(tableFrames.maxTaskCpuMs).toBeLessThan(50);
    expect(tableFrames.maxFrameCpuMs).toBeLessThan(50);

    await stepTo(1);
    const pill = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-pill"]',
    );
    await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);

    // --- 100,000-character write + scroll-follow + split-pane isolation + responsive Stop ---
    const bigNoteId = await writeNote(
      window,
      "Long harbour report",
      Array.from({ length: 18 }, (_, i) => ({
        text: `Seed section ${i + 1}: Initial winter sailing notes for berth ${i + 1}.`,
      })),
      { folderId },
    );
    await openNote(window, bigNoteId);

    const unit =
      "North Harbor seasonal operations maintained steady throughput across winter crossings, berth inspections, crew rotations, and coastal weather advisories without interruption. ";
    // 600 * 172 chars = 103,200 chars streamed in realistic chunks.
    await setScenario({
      skipLand: true,
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"¶18+","text":"',
        },
        { burst: { kind: "unit", unit, count: 600, delayMs: 1 } },
        { gate: 1 },
        { emitJsonText: "\n\nFinal streaming tail after scrolling." },
        { gate: 2 },
      ],
      changes: [],
    });

    const bigFrames = await measureStreamedFrameBudget(window, async () => {
      await sendAsk(window, "Write the full 100K report");
      const bigDraft = frontMind(window).getByTestId("streamed-draft");
      await expect
        .poll(() => bigDraft.evaluate((el) => el.textContent?.length ?? 0), { timeout: 30_000 })
        .toBeGreaterThan(100_000);
    });
    console.log(
      `[4046-cost] 100K-char write real-window CPU: frames=${bigFrames.frameCount} tasks=${bigFrames.taskCount} p50=${bigFrames.p50FrameCpuMs.toFixed(1)}ms p95=${bigFrames.p95FrameCpuMs.toFixed(1)}ms maxTask=${bigFrames.maxTaskCpuMs.toFixed(1)}ms maxFrame=${bigFrames.maxFrameCpuMs.toFixed(1)}ms`,
    );
    expect(bigFrames.frameCount).toBeGreaterThan(5);
    expect(bigFrames.taskCount).toBeGreaterThan(5);
    expect(bigFrames.maxTaskCpuMs).toBeLessThan(50);
    expect(bigFrames.maxFrameCpuMs).toBeLessThan(50);

    // Case 4 & 15: Split pane mid-write hydrates the active draft and keeps scroll-follow independent!
    await splitFromTabMenu(window);
    const panes = window.locator(`[data-testid="mind-pane"][data-mind-id="${bigNoteId}"]`);
    await expect(panes).toHaveCount(2);
    await expect(panes.nth(1).getByTestId("streamed-draft")).toBeVisible();

    // Case 8: Scroll pane 0 to top -> "Go to writing" button appears on pane 0 ONLY!
    const scroller0 = window.getByTestId("mind-scroller").nth(0);
    await scroller0.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    const goToBtn0 = window.getByTestId("tab-group").nth(0).getByTestId("go-to-writing");
    await expect(goToBtn0).toBeVisible();
    await expect(goToBtn0).toHaveText("Go to writing");
    const goToMotion = await goToBtn0.evaluate((el) => {
      const s = getComputedStyle(el);
      return { anim: s.animationName, trans: s.transitionDuration };
    });
    expect(goToMotion).toEqual({ anim: "none", trans: "0s" });

    // Check Simplified Chinese label too!
    await setLanguage(window, "zh-CN");
    await expect(goToBtn0).toHaveText("前往正在写入处");
    await setLanguage(window, "en");

    // Release gate 1 -> pane 0 stays at scrollTop 0 while new tail streams into both panes!
    await stepTo(1);
    await expect(panes.nth(0).getByTestId("streamed-draft")).toContainText(
      "Final streaming tail after scrolling.",
      { timeout: 10_000 },
    );
    await expect(panes.nth(1).getByTestId("streamed-draft")).toContainText(
      "Final streaming tail after scrolling.",
      { timeout: 10_000 },
    );
    expect(await scroller0.evaluate((el) => el.scrollTop)).toBeLessThan(50);

    // Click "Go to writing" -> jumps back to bottom and hides button.
    await pointAndClick(window, goToBtn0);
    await expect(goToBtn0).toHaveCount(0);
    expect(await scroller0.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);

    // Case 5 & 16: Stop clears the draft within 300 ms from click to paint (excluding Playwright's
    // pointer movement in pointAndClick) and leaves zero trace in Note or Word export (#1741).
    const leftGroup = window.getByTestId("tab-group").first();
    await pointAndClick(window, leftGroup);
    const stopBtn = leftGroup.getByTestId("note-ask-stop");
    await window.evaluate(() => {
      const timing = { clickAt: 0, paintClearAt: 0 };
      (globalThis as unknown as { __stopTiming?: typeof timing }).__stopTiming = timing;
      const onClick = (ev: Event) => {
        const el =
          ev.target instanceof Element ? ev.target.closest('[data-testid="note-ask-stop"]') : null;
        if (!el || timing.clickAt > 0) return;
        timing.clickAt = performance.now();
        document.removeEventListener("click", onClick, true);
      };
      document.addEventListener("click", onClick, true);
      const mo = new MutationObserver(() => {
        if (timing.clickAt === 0 || timing.paintClearAt > 0) return;
        if (document.querySelectorAll('[data-testid="streamed-draft"]').length === 0) {
          mo.disconnect();
          requestAnimationFrame(() => {
            timing.paintClearAt = performance.now();
          });
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    });
    await pointAndClick(window, stopBtn);
    await expect(window.getByTestId("streamed-draft")).toHaveCount(0, { timeout: 5_000 });
    await expect
      .poll(() =>
        window.evaluate(
          () =>
            (globalThis as unknown as { __stopTiming?: { paintClearAt: number } }).__stopTiming
              ?.paintClearAt ?? 0,
        ),
      )
      .toBeGreaterThan(0);
    const stopElapsedMs = await window.evaluate(() => {
      const t = (
        globalThis as unknown as { __stopTiming?: { clickAt: number; paintClearAt: number } }
      ).__stopTiming;
      return t && t.clickAt > 0 && t.paintClearAt > t.clickAt ? t.paintClearAt - t.clickAt : -1;
    });
    console.log(`[4046-cost] 100K-char Stop click-to-paint latency: ${stopElapsedMs.toFixed(1)}ms`);
    expect(stopElapsedMs).toBeGreaterThan(0);
    expect(stopElapsedMs).toBeLessThan(300);

    // Exported Word/Markdown contains zero stopped-draft text.
    const exportedText = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const md = await bridge.exportMind(id, { format: "markdown" });
      if (typeof md.data === "string") return md.data;
      return new TextDecoder().decode(md.data);
    }, bigNoteId);
    expect(exportedText).toContain("Seed section 1:");
    expect(exportedText).not.toContain("North Harbor seasonal operations");
  } finally {
    await app.close();
  }
});

test("takes the Note's exact look across Word look, Page view, Zoom (container + window), and Light & Dark with zero landing jump", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_STREAM_SCENARIO_FILE: scenarioPath() },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await setTheme(window, "light");
    const { folderId } = await setupFolderAndAgent(window);

    // Import a Word contract so the Note opens in Word look + Page view (`data-word-look`).
    await importWordFile(
      app,
      window,
      sources,
      "Supply agreement v5 (from Northwind).docx",
      contractFile(),
    );
    const mindId = await frontMind(window).getAttribute("data-mind-id");
    expect(mindId).toBeTruthy();
    // Move the imported Word Note into the agent's connected folder so Claude Code can propose to it.
    await window.evaluate(
      async ({ id, fid }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.moveToFolder({ mindIds: [id], folderId: fid });
      },
      { id: mindId ?? "", fid: folderId },
    );

    const existingClause = frontMind(window)
      .locator("p[data-word-look]", { hasText: "Prices are fixed" })
      .first();
    await expect(existingClause).toBeVisible();
    const clauseStyle = await existingClause.evaluate((el) => {
      const s = getComputedStyle(el);
      return { fontFamily: s.fontFamily, fontSize: s.fontSize, textAlign: s.textAlign };
    });

    const newClause =
      "2.1 Prices are held firm for the first twelve months at the rates in Schedule 2. After that, Northwind may adjust its prices once a year by up to 6%, on 45 days’ notice.";
    await setScenario({
      paragraphMatch: "Prices are fixed",
      chunks: [
        {
          emit: '{"mindId":"{{MIND_ID}}","version":"{{VERSION}}","changes":[{"paragraph":"{{PARAGRAPH}}","text":"',
        },
        { emitJsonText: newClause },
        { gate: 1 },
        { emit: '"}]}' },
      ],
      changes: [{ paragraph: "{{PARAGRAPH}}", text: newClause }],
      reply: "Updated clause 2.1.",
    });

    await sendAsk(window, "Update clause 2.1 to say held firm");
    const draftP = frontMind(window).getByTestId("streamed-draft").locator("p").first();
    await expect(draftP).toContainText(newClause, { timeout: 20_000 });
    await expect(draftP).toHaveAttribute("data-word-look", /.+/);

    // 1. Word look + Page view: matches existing clause's font, size, alignment; unsettled ink-meta on white paper.
    const draftStyle = await draftP.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        textAlign: s.textAlign,
        color: s.color,
      };
    });
    expect(draftStyle.fontFamily).toBe(clauseStyle.fontFamily);
    expect(draftStyle.fontSize).toBe(clauseStyle.fontSize);
    expect(draftStyle.textAlign).toBe(clauseStyle.textAlign);
    expect(draftStyle.color).toBe("rgb(101, 107, 116)");

    // 2. Dark mode on a Word-look Page stays paper-white with light ink-meta (#656b74).
    await setTheme(window, "dark");
    const pageBgDark = await window
      .locator(".mind-tab-page[data-word-look]")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(pageBgDark).toBe("rgb(255, 255, 255)");
    await expect(draftP).toHaveCSS("color", "rgb(101, 107, 116)");
    await setTheme(window, "light");

    // 3. Container-width Zoom (Word-look `--word-pt` scaling at narrow width).
    await setWindowSize(app, window, 900, 760);
    await window.waitForTimeout(150);
    const narrowSizes = await window.evaluate(() => {
      const existing = [
        ...document.querySelectorAll<HTMLElement>(".mind-editor > p[data-word-look]"),
      ].find((el) => el.textContent?.includes("Prices are fixed"));
      const streamed = document.querySelector<HTMLElement>(
        '[data-testid="streamed-draft"] p[data-word-look]',
      );
      return {
        existing: existing ? Number.parseFloat(getComputedStyle(existing).fontSize) : 0,
        streamed: streamed ? Number.parseFloat(getComputedStyle(streamed).fontSize) : 0,
      };
    });
    expect(Math.abs(narrowSizes.streamed - narrowSizes.existing)).toBeLessThanOrEqual(0.5);
    await setWindowSize(app, window, 1440, 900);

    // 4. Electron window Zoom (`webContents.setZoomFactor(1.25)`): scales identically to Note text.
    const beforeZoomWidth = await draftP.evaluate((el) => el.getBoundingClientRect().width);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.25);
    });
    await window.waitForTimeout(150);
    const zoomedSizes = await window.evaluate(() => {
      const existing = [
        ...document.querySelectorAll<HTMLElement>(".mind-editor > p[data-word-look]"),
      ].find((el) => el.textContent?.includes("Prices are fixed"));
      const streamed = document.querySelector<HTMLElement>(
        '[data-testid="streamed-draft"] p[data-word-look]',
      );
      return {
        existingSize: existing ? getComputedStyle(existing).fontSize : "",
        streamedSize: streamed ? getComputedStyle(streamed).fontSize : "",
        streamedWidth: streamed ? streamed.getBoundingClientRect().width : 0,
      };
    });
    expect(zoomedSizes.streamedSize).toBe(zoomedSizes.existingSize);
    expect(zoomedSizes.streamedWidth).toBeGreaterThan(0);
    expect(beforeZoomWidth).toBeGreaterThan(0);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.0);
    });

    // 5. Landing on Word-look Note: swaps cleanly with identical Book Antiqua, size, and alignment.
    await stepTo(1);
    const pill = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-pill"]',
    );
    await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
    await expect(frontMind(window).getByTestId("streamed-draft")).toHaveCount(0);
    const landedP = frontMind(window).locator("p", { hasText: "Prices are held firm" }).first();
    await expect(landedP).toBeVisible();
    const landedStyle = await landedP.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        textAlign: s.textAlign,
      };
    });
    expect(landedStyle.fontFamily).toBe(clauseStyle.fontFamily);
    expect(landedStyle.fontSize).toBe(clauseStyle.fontSize);
    expect(landedStyle.textAlign).toBe(clauseStyle.textAlign);
  } finally {
    await app.close();
  }
});
