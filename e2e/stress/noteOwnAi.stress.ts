import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { appDataFolder, conversationsFolder, RUNNING } from "../../src/main/conversationsFolder";
import { openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  dragTabTo,
  frontMind,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "../app";
import { checkAndCiteInNote } from "../ownAiStandIn";
import {
  buildTwoHundredParagraphs,
  writeFactCorpus,
  writeMultiPagePdf,
  writeTenLongTranscripts,
} from "./fixtures";
import {
  assertNoteIntegrity,
  assertNoteMatchesExpected,
  captureStateMatrix,
  type ExpectedChangesManifest,
  type ExpectedNoteBlock,
  type ExpectedNoteManifest,
  measureIdleCpuAndLoops,
  measureMemory,
  measureMotionMomentMedian,
  readExpectedManifest,
  readSavedNoteFingerprint,
  recordMetric,
  type SavedNoteFingerprint,
  startFrameProbe,
  stopFrameProbe,
} from "./helpers";
import { runTypingDuringCheckStress } from "./typingDuringCheck";
import { assertDisplayFrameBudget, recordMotionMetricsSummary } from "./windowHarness";

test.skip(process.platform === "win32", "The stress driver starts from a POSIX shell shim.");

let dataDir: string;
let sources: string;
let home: string;
let bin: string;
let scenarioDir: string;

const driverPath = join(__dirname, "noteOwnAiDriver.mjs");

async function installShim(binDir: string, name = "claude"): Promise<string> {
  const shim = join(binDir, name);
  await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${driverPath}" "$@"\n`);
  await chmod(shim, 0o755);
  return shim;
}

const setScenario = async (scenario: Record<string, unknown>, mindId?: string) => {
  const file = mindId
    ? join(scenarioDir, `scenario.${mindId}.json`)
    : join(scenarioDir, "scenario.json");
  await writeFile(file, JSON.stringify(scenario));
};

const setControl = async (ctrl: Record<string, unknown>) => {
  await writeFile(join(scenarioDir, "control.json"), JSON.stringify(ctrl));
};

const setGate = async (key: string, step: number) => {
  await writeFile(join(scenarioDir, `step.${key}`), String(step));
};

const waitForStage = async (key: string, expectedStage: string, timeout = 30_000) => {
  const stageFile = join(scenarioDir, `stage.${key}`);
  await expect
    .poll(
      async () => {
        try {
          return (await readFile(stageFile, "utf8")).trim();
        } catch {
          return "";
        }
      },
      { timeout },
    )
    .toBe(expectedStage);
};

const readRecordedPid = async (key: string, timeout = 30_000): Promise<number> => {
  const pidFile = join(scenarioDir, `pid.${key}`);
  let pid = 0;
  await expect
    .poll(
      async () => {
        try {
          const val = Number((await readFile(pidFile, "utf8")).trim());
          if (Number.isInteger(val) && val > 1) {
            pid = val;
            return val;
          }
        } catch {
          // waiting for child process to record its PID
        }
        return 0;
      },
      { timeout },
    )
    .toBeGreaterThan(1);
  return pid;
};

async function openNote(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

async function setupFolderWithDocs(
  window: Page,
  folderName: string,
  filePaths: string[],
): Promise<{ folderId: string; docIds: string[] }> {
  const made = await window.evaluate(
    async ({ name, paths }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name, description: "" });
      const added = await bridge.addDocuments(paths, { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      const existing = (await bridge.getAgents()).pairings;
      const claude = existing.find((p) => p.client === "claude-code");
      if (!claude) {
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
      } else {
        await bridge.updateAgent(claude.id, {
          folderIds: [...new Set([...claude.folderIds, folder.id])],
          propose: true,
        });
      }
      return { folderId: folder.id, docIds: added.documents.map((d) => d.id) };
    },
    { name: folderName, paths: filePaths },
  );
  await expect
    .poll(
      async () =>
        window.evaluate(async (ids) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const docs = await bridge.listDocuments();
          const mine = docs.filter((d) => ids.includes(d.id));
          return mine.length === ids.length && mine.every((d) => d.status === "ready");
        }, made.docIds),
      { timeout: 60_000 },
    )
    .toBe(true);
  return made;
}

const turnsOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return bridge.noteTurnsForMind(id);
  }, mindId);

async function waitTurnSettled(window: Page, mindId: string, prevCount: number, timeout = 60_000) {
  await expect
    .poll(
      async () => {
        const turns = await turnsOf(window, mindId);
        return turns.length > prevCount && turns.at(-1)?.outcome !== "working";
      },
      { timeout },
    )
    .toBe(true);
}

async function waitForLandedRequests(
  window: Page,
  mindId: string,
  from: number,
  requests: readonly string[],
) {
  await expect
    .poll(
      async () =>
        (await turnsOf(window, mindId))
          .slice(from)
          .map(({ request, outcome }) => ({ request, outcome })),
      { timeout: 60_000 },
    )
    .toEqual(requests.map((request) => ({ request, outcome: "landed" })));
}

async function sendInNote(window: Page, words: string, now = false): Promise<void> {
  const group = window.locator('[data-testid="tab-group"][data-focused]');
  const input = group.getByTestId("note-ask-input");
  await pointAndClick(window, input);
  await input.fill(words);
  await window.keyboard.press(now ? "ControlOrMeta+Enter" : "Enter");
}

function launchStress(ownAiPath: string) {
  return launchApp(dataDir, {
    home,
    ownAi: ownAiPath,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
}

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
  await mkdir(scenarioDir, { recursive: true });
  await setControl({});
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin, scenarioDir]) {
    await removeDataFolder(folder);
  }
});

test("N1 & N2: question with Citations + jump to PDF page 17, then 3-point summary into empty Note (EN & ZH, 1100/1600, restart verified)", async () => {
  const claude = await installShim(bin);

  for (const lang of ["en", "zh"] as const) {
    const uiLang = lang === "zh" ? "zh-CN" : "en";
    const pdf = await writeMultiPagePdf(sources, lang);
    const corpus = await writeFactCorpus(sources, lang);

    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    let mindId = "";
    let beforeRestart: SavedNoteFingerprint | undefined;
    try {
      await dismissChatSetup(window);
      await setLanguage(window, uiLang);
      await setWindowSize(app, window, 1600, 950);

      const { folderId, docIds } = await setupFolderWithDocs(window, `N1N2-${lang}`, [
        pdf.path,
        ...corpus.slice(0, 3).map((d) => d.path),
      ]);
      const pdfDocId = docIds[0] ?? "";
      const mdDocIds = docIds.slice(1);

      const noteTitle =
        lang === "zh"
          ? "2026 年第三季度全球枢纽港口运营与财务综合复盘笔记（长标题测试用）"
          : "Q3 2026 Global Hub Harbour Operations and Financial Review Note (Long Title Check)";
      mindId = await writeNote(window, noteTitle, [], { folderId });
      await openNote(window, mindId);

      // Ruling 2: Empty Note with own-AI input omits "Press ⌘J to ask.".
      const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');
      const endHint = focusedGroup.getByTestId("end-hint");
      await expect(endHint).toBeVisible();
      await expect(endHint).not.toContainText("⌘J");
      await expect(endHint.getByTestId("end-hint-ask")).toHaveCount(0);

      // Capture empty Note state matrix (1600/1100, EN/ZH, light/dark) once on EN pass
      if (lang === "en") {
        await captureStateMatrix(app, window, {
          name: "n1-empty-note",
          caseId: "N1",
          state: "Empty Note with long title and own-AI input at foot",
          notes:
            "Check header title truncation, single bottom input width, placeholder in EN/ZH, light/dark contrast.",
          restore: { width: 1600, height: 950, lang: uiLang, theme: "light" },
        });
      }

      // N1: Question answered on the files path, checked via reply Check -> jump to page 17 of PDF
      await setScenario({
        key: `n1-${lang}`,
        mode: "question-cited",
        lang,
        docIds: [pdfDocId],
        quoteMatch: "4,820",
        truth: [
          {
            match: "4,820",
            verdict: "supported",
            sourceQuote: lang === "zh" ? "4,820 次集装箱吊装" : "4,820 container lifts",
            explanation: lang === "zh" ? "第 17 页记录了该数字。" : "Page 17 records this figure.",
          },
        ],
      });
      const t0 = Date.now();
      const beforeN1 = (await turnsOf(window, mindId)).length;
      await sendInNote(
        window,
        lang === "zh"
          ? "鹿特丹港区在 2026 年第三季度完成了多少次集装箱吊装？请附带引用。"
          : "How many container lifts did Rotterdam terminal complete in Q3 2026? Cite your source.",
      );
      await waitTurnSettled(window, mindId, beforeN1);
      const n1TotalMs = Date.now() - t0;

      const group = window.locator('[data-testid="tab-group"][data-focused]');
      await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      const panel = group.getByTestId("note-ask-panel");
      await expect(panel).toBeVisible();
      const citedTurn = panel.getByTestId("note-column-turn").last();
      // On the files path, a new reply cites nothing; pressing Check verifies it against the PDF
      // so the User can open page 17 directly from the checked reply's source card (#4392).
      await expect(citedTurn.getByTestId("citation-chip")).toHaveCount(0);
      const replyCheckBtn = citedTurn.getByTestId("reply-check").getByTestId("note-check").last();
      await expect(replyCheckBtn).toBeVisible();
      await pointAndClick(window, replyCheckBtn);
      await expect(replyCheckBtn).toHaveAttribute("data-state", "checked", { timeout: 30_000 });

      if (lang === "en") {
        await captureStateMatrix(app, window, {
          name: "n1-cited-reply",
          caseId: "N1",
          state: "Upward conversation panel with checked reply and Check/Put-in-note actions",
          notes:
            "Compare upward panel spacing, reply typography, check badge contrast, and controls against reference.",
          restore: { width: 1600, height: 950, lang: uiLang, theme: "light" },
        });
      }

      // Jump from the checked reply's source card to page 17 in both 1600 px and 1100 px windows
      for (const width of [1600, 1100]) {
        await setWindowSize(app, window, width, width === 1600 ? 950 : 800);
        if ((await panel.count()) === 0) {
          await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
          await expect(panel).toBeVisible();
        }
        const checkBtnNow = panel
          .getByTestId("note-column-turn")
          .last()
          .getByTestId("reply-check")
          .getByTestId("note-check")
          .last();
        await pointAndClick(window, checkBtnNow);
        const replyCard = window.getByTestId("reply-check-card");
        await expect(replyCard).toBeVisible();
        await pointAndClick(
          window,
          replyCard
            .getByTestId("reply-health-supported")
            .or(replyCard.getByTestId("reply-health-notYetCited"))
            .first(),
        );
        const claimCard = window.getByTestId("claim-card");
        await expect(claimCard).toBeVisible();
        await pointAndClick(window, claimCard.getByTestId("claim-open-quote"));
        await expect(window.getByTestId("pdf-page-number")).toHaveValue("17", { timeout: 15_000 });
        await expect(window.getByTestId("pdf-page-count")).toContainText("24");
        await pointAndClick(
          window,
          window
            .getByTestId("document-tab")
            .locator("..")
            .locator('[data-testid="tab-close"]')
            .first(),
        );
        await expect(window.locator('[data-testid="tab-group"]')).toHaveCount(1);
      }

      // Confirm plain question changed nothing in the Note
      const fpAfterQ = await readSavedNoteFingerprint(window, mindId);
      expect(fpAfterQ.blocks.length).toBe(0);

      // N2: Three-point summary written into empty Note, then cited via Check on the files path
      await setScenario({
        key: `n2-${lang}`,
        mode: "three-point-summary",
        lang,
        docIds: mdDocIds,
      });
      const t2 = Date.now();
      const beforeN2 = (await turnsOf(window, mindId)).length;
      await sendInNote(
        window,
        lang === "zh"
          ? "请把这三份枢纽文档总结为三点摘要直接写入笔记并附带引用。"
          : "Write a three-point summary of the three hub documents directly into this Note with Citations.",
      );
      await waitTurnSettled(window, mindId, beforeN2);
      const afterWriteN2 = await readSavedNoteFingerprint(window, mindId);
      const n2Expected = readExpectedManifest<ExpectedNoteManifest>(scenarioDir, `n2-${lang}`);
      assertNoteMatchesExpected(afterWriteN2, n2Expected.blocks);

      await checkAndCiteInNote(
        window,
        lang === "zh" ? "核对这篇笔记。" : "Check this Note against my Documents.",
      );
      const n2TotalMs = Date.now() - t2;

      beforeRestart = await readSavedNoteFingerprint(window, mindId);
      expect(beforeRestart.blocks).toEqual(afterWriteN2.blocks);
      expect(beforeRestart.citations.length).toBe(3);
      expect(beforeRestart.citations.every((c) => c.check === "found")).toBe(true);

      const mem = await measureMemory(app);
      recordMetric(`N1_N2_${lang}`, {
        n1TotalMs,
        n2TotalMs,
        citations: beforeRestart.citations.length,
        memoryMB: mem.totalMB,
      });
    } finally {
      await app.close();
    }

    // Restart app and verify saved Note content and Citations are identical
    const relaunched = await launchStress(claude);
    try {
      await dismissChatSetup(relaunched.window);
      await openNote(relaunched.window, mindId);
      const afterRestart = await readSavedNoteFingerprint(relaunched.window, mindId);
      expect(afterRestart).toEqual(beforeRestart);
    } finally {
      await relaunched.app.close();
    }
  }
});

test("N3: 3,000-word report with 25-row table and 100 Citations written into Note (EN & ZH, 1100/1600, frames, memory, restart verified)", async () => {
  const claude = await installShim(bin);

  for (const lang of ["en", "zh"] as const) {
    const uiLang = lang === "zh" ? "zh-CN" : "en";
    const corpus = await writeFactCorpus(sources, lang);

    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    let mindId = "";
    let beforeRestart: SavedNoteFingerprint | undefined;
    try {
      await dismissChatSetup(window);
      await setLanguage(window, uiLang);
      await setWindowSize(app, window, 1600, 950);

      const { folderId, docIds } = await setupFolderWithDocs(
        window,
        `N3-${lang}`,
        corpus.map((d) => d.path),
      );
      mindId = await writeNote(
        window,
        lang === "zh" ? "长报告压力测试" : "Long Report Stress Note",
        [],
        { folderId },
      );
      await openNote(window, mindId);

      await setScenario({
        key: `n3-${lang}`,
        mode: "long-report-100-cites",
        lang,
        docIds,
      });

      await startFrameProbe(window);
      const t0 = Date.now();
      let firstDraftMs: number | null = null;
      const beforeTurns = (await turnsOf(window, mindId)).length;
      await sendInNote(
        window,
        lang === "zh"
          ? "请基于全部四份文档撰写一篇 3,000 字深度报告，包含 25 行指标汇总表与 100 处引用。"
          : "Write a 3,000-word comprehensive report with a 25-row summary table and 100 Citations across all four documents.",
      );

      // Watch for streamed draft appearance
      await expect
        .poll(
          async () => {
            const count = await window.locator('[data-testid="streamed-draft"]').count();
            if (count > 0 && firstDraftMs === null) firstDraftMs = Date.now() - t0;
            const turns = await turnsOf(window, mindId);
            return count > 0 || (turns.length > beforeTurns && turns.at(-1)?.outcome !== "working");
          },
          { timeout: 90_000 },
        )
        .toBe(true);

      await waitTurnSettled(window, mindId, beforeTurns, 120_000);
      const afterWriteN3 = await readSavedNoteFingerprint(window, mindId);
      const n3Expected = readExpectedManifest<ExpectedNoteManifest>(scenarioDir, `n3-${lang}`);
      assertNoteMatchesExpected(afterWriteN3, n3Expected.blocks, n3Expected.tableCells);

      // Cite all 100 sourced facts via Check on the files path before measuring layout, memory & restart (#4392)
      await checkAndCiteInNote(
        window,
        lang === "zh" ? "核对这篇笔记。" : "Check this Note against my Documents.",
        { timeout: 120_000 },
      );
      const totalMs = Date.now() - t0;
      const frames = await stopFrameProbe(window);
      const mem = await measureMemory(app);

      // Verify both 1600 px and 1100 px layout with 3,000-word report + table + 100 Citations
      await setWindowSize(app, window, 1100, 800);
      await expect(frontMind(window).locator("table")).toBeVisible();
      await setWindowSize(app, window, 1600, 950);

      beforeRestart = await readSavedNoteFingerprint(window, mindId);
      expect(beforeRestart.blocks).toEqual(afterWriteN3.blocks);
      expect(beforeRestart.tableCells).toEqual(afterWriteN3.tableCells);
      if (lang === "en") {
        expect(beforeRestart.wordCount).toBeGreaterThanOrEqual(3000);
      } else {
        expect(beforeRestart.fullText.length).toBeGreaterThanOrEqual(6000);
      }
      expect(beforeRestart.citations.length).toBe(100);
      expect(beforeRestart.citations.every((c) => c.check === "found")).toBe(true);

      recordMetric(`N3_${lang}`, {
        firstDraftMs,
        totalMs,
        wordCount: beforeRestart.wordCount,
        charCount: beforeRestart.fullText.length,
        citations: beforeRestart.citations.length,
        tableCells: beforeRestart.tableCells.length,
        frames,
        memoryMB: mem.totalMB,
        memoryByType: mem.byType,
      });
    } finally {
      await app.close();
    }

    // Restart and verify all 3,000 words, table, and 100 Citations survived identically
    const relaunched = await launchStress(claude);
    try {
      await dismissChatSetup(relaunched.window);
      await openNote(relaunched.window, mindId);
      const afterRestart = await readSavedNoteFingerprint(relaunched.window, mindId);
      expect(afterRestart).toEqual(beforeRestart);
    } finally {
      await relaunched.app.close();
    }
  }
});

test("N4, N5, N6: Change cards (apply, discard, Undo, apply all), unopened Note change, and user edits while waiting (EN & ZH)", async () => {
  const claude = await installShim(bin);

  for (const lang of ["en", "zh"] as const) {
    const uiLang = lang === "zh" ? "zh-CN" : "en";
    const corpus = await writeFactCorpus(sources, lang);
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    let noteAId = "";
    let noteBId = "";
    let noteN6Id = "";
    let fpA: SavedNoteFingerprint | undefined;
    let fpB: SavedNoteFingerprint | undefined;
    let fpN6: SavedNoteFingerprint | undefined;
    try {
      await dismissChatSetup(window);
      await setLanguage(window, uiLang);
      await setWindowSize(app, window, 1600, 950);

      const { folderId, docIds } = await setupFolderWithDocs(window, `N456-${lang}`, [
        corpus[0]?.path ?? "",
      ]);

      const paras =
        lang === "zh"
          ? [
              "第一段：原稿记录西雅图港口的日常航次安排。",
              "第二段：原稿记录鹿特丹港口的岸电接驳情况。",
              "第三段：原稿记录新加坡港口的冷链仓储调度。",
              "第四段：原稿记录釜山港口的集装箱周转效率。",
              "第五段：原稿记录全年的安全巡检与维护计划。",
            ]
          : [
              "Paragraph 1: Original record of Seattle daily sailing schedules.",
              "Paragraph 2: Original record of Rotterdam shore-power connections.",
              "Paragraph 3: Original record of Singapore cold-chain warehouse dispatch.",
              "Paragraph 4: Original record of Busan container turnaround efficiency.",
              "Paragraph 5: Original record of annual safety inspection routines.",
            ];

      noteAId = await writeNote(
        window,
        lang === "zh" ? "修订卡片压力笔记" : "Change Cards Stress Note",
        paras.map((text) => ({ text })),
        { folderId },
      );
      noteBId = await writeNote(
        window,
        lang === "zh" ? "后台未打开笔记" : "Background Unopened Note",
        [
          {
            text:
              lang === "zh"
                ? "后台笔记原有第一段内容，用于验证未打开状态下的修订。"
                : "Original paragraph in the unopened background Note.",
          },
        ],
        { folderId },
      );

      await openNote(window, noteAId);
      const editor = frontMind(window).getByTestId("mind-editor");

      // N4: Propose 5 waiting changes across all 5 paragraphs (in 3 separate requests targeting
      // the Note so we get multiple Change Cards AND trigger the 3+ proposals Accept all / Reject all bar)
      const revised =
        lang === "zh"
          ? [
              "西雅图港务部门重新编制了早晚高峰发船时刻并接入实时调度 {{H}}。",
              "鹿特丹港区岸电基础设施改造完工后能耗显著下降 {{H}}。",
              "新加坡冷链仓全面上线全程温控追溯以降低损耗 {{H}}。",
              "釜山码头通过岸桥协同排班明显缩短单箱作业耗时 {{H}}。",
              "全年度设备检修方案已调整为月度闭环复查机制 {{H}}。",
            ]
          : [
              "Paragraph 1 (revised): Seattle optimized peak daily sailing schedules {{H}}.",
              "Paragraph 2 (revised): Rotterdam lifted shore-power coverage to ninety percent {{H}}.",
              "Paragraph 3 (revised): Singapore cold-chain dispatch added end-to-end thermal tracking {{H}}.",
              "Paragraph 4 (revised): Busan improved container crane turnaround speed by ten percent {{H}}.",
              "Paragraph 5 (revised): Annual safety inspections moved to monthly closed-loop audits {{H}}.",
            ];

      await setScenario({
        key: `n4-${lang}`,
        mode: "propose-existing",
        lang,
        docIds,
        changes: revised.map((text, idx) => ({ paragraph: `¶${idx + 1}`, text })),
      });
      const beforeN4 = (await turnsOf(window, noteAId)).length;
      await sendInNote(
        window,
        lang === "zh"
          ? "请重写这篇笔记的全部五段并补充引用。"
          : "Rewrite all five paragraphs with Citations.",
      );
      await waitTurnSettled(window, noteAId, beforeN4);

      const cards = window.getByTestId("change-card");
      await expect(cards.first()).toBeVisible({ timeout: 20_000 });
      const cardCountInitial = await cards.count();

      if (lang === "en") {
        await captureStateMatrix(app, window, {
          name: "n4-change-cards-waiting",
          caseId: "N4",
          state: `Waiting change card(s) (${cardCountInitial} card(s) for 5 paragraph rewrites)`,
          notes:
            "Check side card alignment, Accept/Reject button clarity, 1600px side margin vs 1100px narrow folding.",
          restore: { width: 1600, height: 950, lang: uiLang, theme: "light" },
        });
      }

      // Ruling 3: Verify narrow 1100px review bar in both EN & ZH fits on one line, shows "1/5",
      // hides "from …", and steps + acts on the current change via keyboard/click.
      await setWindowSize(app, window, 1100, 800);
      const narrowBar = window.getByTestId("changes-foot-bar");
      await expect(narrowBar).toBeVisible();
      await expect(narrowBar).toHaveAttribute("data-narrow", "true");
      await expect(narrowBar.getByTestId("changes-foot-position")).toHaveText(
        `1/${cardCountInitial}`,
      );
      await expect(narrowBar.getByTestId("changes-foot-from")).toHaveCount(0);
      await expect(narrowBar.getByTestId("changes-foot-reject")).toBeVisible();
      await expect(narrowBar.getByTestId("changes-foot-accept")).toBeVisible();
      const narrowBox = await narrowBar.boundingBox();
      expect(narrowBox).toBeTruthy();
      if (narrowBox) {
        expect(narrowBox.x).toBeGreaterThanOrEqual(0);
        expect(narrowBox.x + narrowBox.width).toBeLessThanOrEqual(1100);
        expect(narrowBox.height).toBeLessThanOrEqual(36);
      }
      // Immediately at 1/5, paragraph 1 is quietly marked in the Note and paragraph 2 is not.
      await expect(
        editor.locator(":scope > p").nth(0).locator(".proposal-current"),
      ).not.toHaveCount(0);
      await expect(editor.locator(":scope > p").nth(1).locator(".proposal-current")).toHaveCount(0);
      await pointAndClick(window, narrowBar.getByTestId("changes-foot-next"));
      await expect(narrowBar.getByTestId("changes-foot-position")).toHaveText(
        `2/${cardCountInitial}`,
      );
      await expect(editor.locator(":scope > p").nth(0).locator(".proposal-current")).toHaveCount(0);
      await expect(
        editor.locator(":scope > p").nth(1).locator(".proposal-current"),
      ).not.toHaveCount(0);
      await pointAndClick(window, narrowBar.getByTestId("changes-foot-prev"));
      await expect(narrowBar.getByTestId("changes-foot-position")).toHaveText(
        `1/${cardCountInitial}`,
      );
      await expect(
        editor.locator(":scope > p").nth(0).locator(".proposal-current"),
      ).not.toHaveCount(0);
      await setWindowSize(app, window, 1600, 950);
      await expect(cards.first()).toBeVisible();

      // Test Discard -> Undo -> Apply on the waiting change card(s), verifying Undo restores the card
      await pointAndClick(window, cards.first().getByTestId("change-reject"));
      await expect(editor).toContainText(
        lang === "zh" ? "第一段：原稿记录" : "Paragraph 1: Original record",
      );
      // Undo the discard with ControlOrMeta+Z -> card returns!
      await pointAndClick(window, editor.locator(":scope > p").first());
      await window.keyboard.press("ControlOrMeta+z");
      await expect(cards.first()).toBeVisible({ timeout: 10_000 });

      // Accept (or Accept all if 3+ cards show proposals-bar)
      const acceptAll = window.getByTestId("proposals-accept-all");
      if (await acceptAll.isVisible()) {
        await pointAndClick(window, acceptAll);
      } else {
        while ((await cards.count()) > 0) {
          await pointAndClick(window, cards.first().getByTestId("change-accept"));
        }
      }
      await expect(cards).toHaveCount(0, { timeout: 15_000 });

      // Test 3+ independent waiting cards (using separate non-open proposals on noteB -> open noteB -> Accept all!)
      await openNote(window, noteAId);
      const bParas = [
        lang === "zh" ? "后台第一段原稿内容。" : "Background paragraph one original.",
        lang === "zh" ? "后台第二段原稿内容。" : "Background paragraph two original.",
        lang === "zh" ? "后台第三段原稿内容。" : "Background paragraph three original.",
        lang === "zh" ? "后台第四段原稿内容。" : "Background paragraph four original.",
      ];
      noteBId = await writeNote(
        window,
        lang === "zh" ? "后台未打开笔记（多修订）" : "Background Unopened Multi-Change Note",
        bParas.map((text) => ({ text })),
        { folderId },
      );

      // Re-open noteA and verify every accepted revision and Citation block-by-block on noteA
      fpA = await readSavedNoteFingerprint(window, noteAId);
      const n4Expected = readExpectedManifest<ExpectedChangesManifest>(scenarioDir, `n4-${lang}`);
      assertNoteMatchesExpected(
        fpA,
        n4Expected.changes.flatMap((c) => c.blocks),
      );

      // N6: Create a fresh User-authored Note, propose a waiting change on ¶3-¶5 (>50% User text),
      // then person types edits into ¶1 (unrelated) AND ¶3 (conflicting with waiting change)
      const n6Paras =
        lang === "zh"
          ? [
              "独立原稿第一段：港口晨间调度需要核对风速和潮位数据。",
              "独立原稿第二段：货车进场通道在七点半达到通行峰值。",
              "独立原稿第三段：集装箱岸桥每日完成三次预防性巡检。",
              "独立原稿第四段：冷链仓温控传感器每五分钟上报一次读数。",
              "独立原稿第五段：夜间值班组负责交接次日首班船舱单。",
            ]
          : [
              "Fresh user paragraph 1: Morning harbour dispatch checks wind speed and tide levels.",
              "Fresh user paragraph 2: Freight truck gates reach peak arrival volume at 07:30.",
              "Fresh user paragraph 3: Container gantry cranes pass three preventative checks daily.",
              "Fresh user paragraph 4: Cold-chain warehouse sensors report temperatures every five minutes.",
              "Fresh user paragraph 5: Night watch teams verify manifests for the first morning sailing.",
            ];
      noteN6Id = await writeNote(
        window,
        lang === "zh" ? "人工与待审修订并发笔记" : "Concurrent Human Edit Note",
        n6Paras.map((text) => ({ text })),
        { folderId },
      );
      await openNote(window, noteN6Id);
      const editorN6 = frontMind(window).getByTestId("mind-editor");

      await setScenario({
        key: `n6-${lang}`,
        mode: "propose-existing",
        lang,
        docIds,
        changes: [
          {
            paragraph: "¶3",
            text:
              lang === "zh"
                ? "港口设备巡检流程现改为自动化远控监测并实时报警。"
                : "Paragraph 3 (conflicting proposal): AI proposed rewrite for paragraph 3.",
          },
          {
            paragraph: "¶4",
            text:
              lang === "zh"
                ? "冷链仓温湿度指标已统一接入云端看板并按分钟归档 {{H}}。"
                : "Paragraph 4 (independent proposal): AI proposed rewrite for paragraph 4 {{H}}.",
          },
          {
            paragraph: "¶5",
            text:
              lang === "zh"
                ? "夜班交接清单改为电子签核并在清晨自动同步至调度台。"
                : "Paragraph 5 (independent proposal): AI proposed rewrite for paragraph 5.",
          },
        ],
      });
      const beforeN6 = (await turnsOf(window, noteN6Id)).length;
      await sendInNote(
        window,
        lang === "zh" ? "请重写第三到第五段。" : "Rewrite paragraphs 3 to 5.",
      );
      await waitTurnSettled(window, noteN6Id, beforeN6);
      await expect(cards.first()).toBeVisible({ timeout: 20_000 });

      // User types into Paragraph 1 (unrelated)
      const endOfLine = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
      const userMarker1 = lang === "zh" ? " [人工补充甲]" : " [HUMAN-EDIT-P1]";
      await pointAndClick(window, editorN6.locator(":scope > p").nth(0));
      await window.keyboard.press(endOfLine);
      await window.keyboard.type(userMarker1);

      // User types into Paragraph 3 (overlapping with waiting change)
      const userMarker3 = lang === "zh" ? " [人工补充丙]" : " [HUMAN-EDIT-P3]";
      await pointAndClick(window, editorN6.locator(":scope > p").nth(2));
      await window.keyboard.press(endOfLine);
      await window.keyboard.type(userMarker3);

      // Accept/clear remaining waiting cards and ensure human edits survived
      const acceptAll2 = window.getByTestId("proposals-accept-all");
      if (await acceptAll2.isVisible()) {
        await pointAndClick(window, acceptAll2);
      } else {
        while ((await cards.count()) > 0) {
          const btn = cards.first().getByTestId("change-accept");
          if (await btn.isVisible()) await pointAndClick(window, btn);
          else await pointAndClick(window, cards.first().getByTestId("change-reject"));
        }
      }
      fpN6 = await readSavedNoteFingerprint(window, noteN6Id);
      const n6Expected = readExpectedManifest<ExpectedChangesManifest>(scenarioDir, `n6-${lang}`);
      const n6Change3 = n6Expected.changes[0]?.blocks[0];
      const n6Change4 = n6Expected.changes[1]?.blocks[0];
      const n6Change5 = n6Expected.changes[2]?.blocks[0];
      expect(fpN6.blocks.length).toBe(5);
      expect(fpN6.blocks[0]).toBe(`${n6Paras[0]}${userMarker1}`);
      expect(fpN6.blocks[1]).toBe(n6Paras[1]);
      expect(n6Change3 && n6Change4 && n6Change5).toBeTruthy();
      if (n6Change3 && n6Change4 && n6Change5) {
        assertNoteMatchesExpected(
          {
            ...fpN6,
            blocks: fpN6.blocks.slice(2),
            citations: fpN6.citations
              .filter((c) => c.blockIndex >= 2)
              .map((c) => ({ ...c, blockIndex: c.blockIndex - 2 })),
          },
          [{ ...n6Change3, text: `${n6Change3.text}${userMarker3}` }, n6Change4, n6Change5],
        );
      }
      recordMetric(`N6_${lang}`, {
        p1HumanEditPreserved: true,
        p3ConflictingHumanEditPreserved: true,
      });

      // Return to noteA before N5
      await openNote(window, noteAId);

      // N5: Propose 3 separate changes to Note B while Note A is open in front (Note B is NOT open),
      // exercising both background-Note proposals AND 3+ separate cards with Accept all!
      for (let k = 1; k <= 3; k += 1) {
        await setScenario({
          key: `n5-${lang}-${k}`,
          mode: "propose-existing",
          lang,
          targetMindId: noteBId,
          docIds,
          changes: [
            {
              paragraph: `¶${k}`,
              text:
                lang === "zh"
                  ? `后台笔记修订第 ${k} 段：在未打开时由 AI 提出修订 {{H}}。`
                  : `Updated background Note paragraph ${k} proposed while Note was not open {{H}}.`,
            },
          ],
        });
        const beforeN5 = (await turnsOf(window, noteAId)).length;
        await sendInNote(
          window,
          lang === "zh"
            ? `请修改后台笔记的第 ${k} 段。`
            : `Update paragraph ${k} of the unopened background Note.`,
        );
        await waitTurnSettled(window, noteAId, beforeN5);
      }

      // Now open Note B and verify 3 waiting change cards + Accept all bar appear, then apply all!
      await openNote(window, noteBId);
      const bCards = window.getByTestId("change-card");
      await expect(bCards).toHaveCount(3, { timeout: 15_000 });
      const bar = window
        .getByTestId("changes-foot-bar")
        .or(window.getByTestId("proposals-bar"))
        .first();
      await expect(bar).toBeVisible();
      await pointAndClick(
        window,
        bar.getByRole("button", { name: lang === "zh" ? "全部接受" : "Accept all" }),
      );
      await expect(bCards).toHaveCount(0, { timeout: 15_000 });

      fpB = await readSavedNoteFingerprint(window, noteBId);
      const n5ExpectedBlocks: ExpectedNoteBlock[] = [
        ...readExpectedManifest<ExpectedChangesManifest>(
          scenarioDir,
          `n5-${lang}-1`,
        ).changes.flatMap((c) => c.blocks),
        ...readExpectedManifest<ExpectedChangesManifest>(
          scenarioDir,
          `n5-${lang}-2`,
        ).changes.flatMap((c) => c.blocks),
        ...readExpectedManifest<ExpectedChangesManifest>(
          scenarioDir,
          `n5-${lang}-3`,
        ).changes.flatMap((c) => c.blocks),
        { text: bParas[3] ?? "", citations: [] },
      ];
      assertNoteMatchesExpected(fpB, n5ExpectedBlocks);

      recordMetric(`N4_N5_${lang}`, {
        noteACitations: fpA.citations.length,
        noteBCitations: fpB.citations.length,
      });
    } finally {
      await app.close();
    }

    // Restart and verify Note A, Note B, and N6 Note all persisted identically
    const relaunched = await launchStress(claude);
    try {
      await dismissChatSetup(relaunched.window);
      await openNote(relaunched.window, noteAId);
      expect(await readSavedNoteFingerprint(relaunched.window, noteAId)).toEqual(fpA);
      await openNote(relaunched.window, noteBId);
      expect(await readSavedNoteFingerprint(relaunched.window, noteBId)).toEqual(fpB);
      await openNote(relaunched.window, noteN6Id);
      expect(await readSavedNoteFingerprint(relaunched.window, noteN6Id)).toEqual(fpN6);
    } finally {
      await relaunched.app.close();
    }
  }
});

test("N7 & N8: Queued messages while running + mid-run steer (EN & ZH)", async () => {
  const claude = await installShim(bin);

  for (const lang of ["en", "zh"] as const) {
    const uiLang = lang === "zh" ? "zh-CN" : "en";
    const corpus = await writeFactCorpus(sources, lang);
    const initText = lang === "zh" ? "初始段落。" : "Initial paragraph.";
    const steerBase = lang === "zh" ? "基准段落。" : "Baseline paragraph.";
    let mindId = "";
    let steerMindId = "";
    let fpQ: SavedNoteFingerprint | null = null;
    let fpS: SavedNoteFingerprint | null = null;
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, uiLang);
      await setWindowSize(app, window, 1600, 950);

      const { folderId } = await setupFolderWithDocs(window, `N78-${lang}`, [
        corpus[0]?.path ?? "",
      ]);
      mindId = await writeNote(
        window,
        lang === "zh" ? "队列与中途引导测试" : "Queue and Steer Note",
        [{ text: initText }],
        { folderId },
      );
      await openNote(window, mindId);

      // N7: Queue two follow-up messages while turn 1 is gated
      await setGate(`n7-${lang}`, 0);
      await setScenario({ key: `n7-${lang}`, mode: "queue-turns", lang });
      const beforeN7 = (await turnsOf(window, mindId)).length;
      const req1 = lang === "zh" ? "第一条主请求" : "First primary request";
      const req2 = lang === "zh" ? "第二条排队请求" : "Second queued request";
      const req3 = lang === "zh" ? "第三条排队请求" : "Third queued request";

      await sendInNote(window, req1);
      await waitForStage(`n7-${lang}`, "turn1-working");

      // Send 2 follow-ups while turn 1 runs -> upward panel shows both waiting bubbles
      await sendInNote(window, req2);
      await sendInNote(window, req3);

      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const held = group.getByTestId("note-column-held");
      await expect(held).toHaveCount(2, { timeout: 10_000 });

      // On the running Note itself, + New conversation stays disabled (clicking it does not blank
      // the running conversation), live dot shows in Sidebar, and Edit/Copy/Discard reveal on
      // keyboard focus.
      const sameNotePlus = group.getByTestId("conversation-new-button");
      await expect(sameNotePlus).toHaveAttribute("aria-disabled", "true");
      await pointAndClick(window, sameNotePlus);
      await expect(held).toHaveCount(2);
      await expect(group.getByTestId("note-ask-stop")).toBeVisible();
      await expect(
        window.getByTestId("sidebar-conversations").getByTestId("conversation-live-dot"),
      ).toHaveCount(1);
      const firstEdit = held.first().getByTestId("note-column-edit");
      const firstCopy = held.first().getByTestId("note-column-copy-request");
      const firstDiscard = held.first().getByTestId("note-column-discard");
      await firstEdit.focus();
      expect(await firstEdit.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
      expect(await firstCopy.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
      expect(await firstDiscard.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);

      if (lang === "en") {
        await captureStateMatrix(app, window, {
          name: "n7-working-and-queued",
          caseId: "N7",
          state: "Working state with 2 queued follow-up messages waiting in upward panel",
          notes:
            "Check working status line, seconds timer, Stop/Send toggle, and queued Waiting/Edit/Discard/Send-now controls.",
          restore: { width: 1600, height: 950, lang: uiLang, theme: "light" },
        });
      }

      // Discard the 3rd queued message (second held bubble), keeping req2 queued
      await pointAndClick(window, group.getByTestId("note-column-discard").last());
      await expect(held).toHaveCount(1, { timeout: 10_000 });

      // Release gate and wait for turn 1 and queued turn 2 to settle
      await setGate(`n7-${lang}`, 1);
      await waitForLandedRequests(window, mindId, beforeN7, [req1, req2]);

      fpQ = await readSavedNoteFingerprint(window, mindId);
      const n7Expected = readExpectedManifest<ExpectedNoteManifest>(scenarioDir, `n7-${lang}`);
      expect(fpQ.blocks[0]).toBe(initText);
      expect(fpQ.fullText).not.toContain(req3);
      assertNoteMatchesExpected(
        {
          ...fpQ,
          blocks: fpQ.blocks.slice(1),
          citations: fpQ.citations
            .filter((c) => c.blockIndex >= 1)
            .map((c) => ({ ...c, blockIndex: c.blockIndex - 1 })),
        },
        n7Expected.blocks,
      );
      expect(fpQ.blocks[1]).toBe(
        lang === "zh" ? `队列回合 1 写入：${req1}` : `Queued turn 1 wrote: ${req1}`,
      );
      expect(fpQ.blocks[2]).toBe(
        lang === "zh" ? `队列回合 2 写入：${req2}` : `Queued turn 2 wrote: ${req2}`,
      );

      // N8: Steer mid-run on a fresh Note
      steerMindId = await writeNote(
        window,
        lang === "zh" ? "中途引导笔记" : "Mid-Run Steer Note",
        [{ text: steerBase }],
        { folderId },
      );
      await openNote(window, steerMindId);
      await setGate(`n8-${lang}`, 0);
      await setScenario({ key: `n8-${lang}`, mode: "steer-mid-run", lang });
      const beforeN8 = (await turnsOf(window, steerMindId)).length;

      const original = lang === "zh" ? "请汇总西雅图枢纽情况" : "Summarize Seattle Hub operations";
      await sendInNote(window, original);
      await waitForStage(`n8-${lang}`, "before-steer");

      const steerWords =
        lang === "zh"
          ? "改为聚焦鹿特丹枢纽岸电数据"
          : "Switch focus to Rotterdam shore-power metrics";
      await sendInNote(window, steerWords, true);
      await waitForStage(`n8-${lang}`, "steer-queued");
      await setGate(`n8-${lang}`, 1);

      await waitForLandedRequests(window, steerMindId, beforeN8, [original, steerWords]);
      await expect
        .poll(async () => (await readSavedNoteFingerprint(window, steerMindId)).fullText, {
          timeout: 20_000,
        })
        .toContain(steerWords);

      fpS = await readSavedNoteFingerprint(window, steerMindId);
      const n8Expected = readExpectedManifest<ExpectedNoteManifest>(scenarioDir, `n8-${lang}`);
      expect(fpS.blocks[0]).toBe(steerBase);
      assertNoteMatchesExpected(
        {
          ...fpS,
          blocks: fpS.blocks.slice(1),
          citations: fpS.citations
            .filter((c) => c.blockIndex >= 1)
            .map((c) => ({ ...c, blockIndex: c.blockIndex - 1 })),
        },
        n8Expected.blocks,
      );
      expect(fpS.blocks[1]).toBe(
        lang === "zh" ? `已按中途调整写入：${steerWords}` : `Steered write applied: ${steerWords}`,
      );

      recordMetric(`N7_N8_${lang}`, { queuedTurns: 3, steered: true });
    } finally {
      await app.close();
    }

    const relaunched = await launchStress(claude);
    try {
      await dismissChatSetup(relaunched.window);
      await openNote(relaunched.window, mindId);
      expect(await readSavedNoteFingerprint(relaunched.window, mindId)).toEqual(fpQ);
      await openNote(relaunched.window, steerMindId);
      expect(await readSavedNoteFingerprint(relaunched.window, steerMindId)).toEqual(fpS);
    } finally {
      await relaunched.app.close();
    }
  }
});

test("N9: Stop at each stage (before first word, during Tool call, mid-write) leaves Note completely clean (EN & ZH)", async () => {
  const claude = await installShim(bin);

  for (const lang of ["en", "zh"] as const) {
    const uiLang = lang === "zh" ? "zh-CN" : "en";
    const corpus = await writeFactCorpus(sources, lang);
    let mindId = "";
    let fpAfter: SavedNoteFingerprint | null = null;
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, uiLang);
      await setWindowSize(app, window, 1600, 950);

      const { folderId, docIds } = await setupFolderWithDocs(window, `N9-${lang}`, [
        corpus[0]?.path ?? "",
      ]);
      const baseText =
        lang === "zh"
          ? "原始保留段落：任何中途停止都不应污染或删除这段文字。"
          : "Original preserved paragraph: stopping at any stage must never corrupt or alter this text.";
      mindId = await writeNote(
        window,
        lang === "zh" ? "三阶段停止测试" : "Three-Stage Stop Note",
        [{ text: baseText }],
        { folderId },
      );
      await openNote(window, mindId);
      const group = window.locator('[data-testid="tab-group"][data-focused]');

      const leakedToken = "LEAKED-DRAFT-MUST-VANISH-N9";
      const stages = [
        {
          id: `n9a-${lang}`,
          mode: "gate-before-first-word",
          stage: "before-first-word",
          prompt: lang === "zh" ? "第一阶段停止测试" : "Stage A stop test",
        },
        {
          id: `n9b-${lang}`,
          mode: "gate-during-tool",
          stage: "during-tool",
          prompt: lang === "zh" ? "第二阶段停止测试" : "Stage B stop test",
        },
        {
          id: `n9c-${lang}`,
          mode: "gate-mid-write",
          stage: "mid-write",
          prompt: lang === "zh" ? "第三阶段停止测试" : "Stage C stop test",
        },
      ];

      for (const s of stages) {
        await setGate(s.id, 0);
        await setScenario({
          key: s.id,
          mode: s.mode,
          lang,
          docId: docIds[0],
          draftText: `${leakedToken} ${s.id} draft paragraph one.\n\n${leakedToken} draft paragraph two.`,
        });
        const before = (await turnsOf(window, mindId)).length;
        await sendInNote(window, s.prompt);
        await waitForStage(s.id, s.stage);

        if (s.stage === "mid-write") {
          await expect(window.locator('[data-testid="streamed-draft"]')).toBeVisible({
            timeout: 15_000,
          });
        }

        const stopBtn = group.getByTestId("note-ask-stop");
        await expect(stopBtn).toBeVisible();
        await pointAndClick(window, stopBtn);

        await waitTurnSettled(window, mindId, before, 30_000);
        await expect(window.locator('[data-testid="streamed-draft"]')).toHaveCount(0);

        const fp = await readSavedNoteFingerprint(window, mindId);
        assertNoteIntegrity(fp, {
          exactFragments: [baseText],
          forbiddenFragments: [leakedToken],
        });
      }

      // Verify a normal follow-up request succeeds immediately after all 3 stops
      await setScenario({
        key: `n9-after-${lang}`,
        mode: "three-point-summary",
        lang,
        docIds,
        append: true,
      });
      const beforeAfter = (await turnsOf(window, mindId)).length;
      await sendInNote(
        window,
        lang === "zh" ? "停止后再正常写入摘要。" : "Write summary cleanly after stops.",
      );
      await waitTurnSettled(window, mindId, beforeAfter);
      fpAfter = await readSavedNoteFingerprint(window, mindId);
      const n9Expected = readExpectedManifest<ExpectedNoteManifest>(
        scenarioDir,
        `n9-after-${lang}`,
      );
      expect(fpAfter.blocks[0]).toBe(baseText);
      expect(fpAfter.fullText).not.toContain(leakedToken);
      assertNoteMatchesExpected(
        {
          ...fpAfter,
          blocks: fpAfter.blocks.slice(1),
          citations: fpAfter.citations
            .filter((c) => c.blockIndex >= 1)
            .map((c) => ({ ...c, blockIndex: c.blockIndex - 1 })),
        },
        n9Expected.blocks,
      );

      recordMetric(`N9_${lang}`, {
        stagesStopped: 3,
        zeroLeak: true,
        recoveryOk: true,
      });
    } finally {
      await app.close();
    }

    const relaunched = await launchStress(claude);
    try {
      await dismissChatSetup(relaunched.window);
      await openNote(relaunched.window, mindId);
      expect(await readSavedNoteFingerprint(relaunched.window, mindId)).toEqual(fpAfter);
    } finally {
      await relaunched.app.close();
    }
  }
});

test("N10: Three conversations in three Notes running concurrently with zero cross-talk (restart verified)", async () => {
  const claude = await installShim(bin);
  const corpus = await writeFactCorpus(sources, "en");
  const { app, window } = await launchStress(claude);
  await acceptPlainTextKeys(window);
  const mindIds: string[] = [];
  const fingerprints: Record<string, Awaited<ReturnType<typeof readSavedNoteFingerprint>>> = {};

  try {
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 950);

    const { folderId, docIds } = await setupFolderWithDocs(
      window,
      "N10-Concurrent",
      corpus.slice(0, 3).map((d) => d.path),
    );

    for (let i = 0; i < 3; i += 1) {
      const id = await writeNote(
        window,
        `Concurrent Note ${i + 1}`,
        [{ text: `Base text exclusive to Note ${i + 1}.` }],
        { folderId },
      );
      mindIds.push(id);
      await setGate(`n10-${i + 1}`, 0);
      await setScenario(
        {
          key: `n10-${i + 1}`,
          mode: "concurrent-note",
          lang: "en",
          gated: true,
          marker: `ALPHA-NOTE-${i + 1}`,
          docIds: [docIds[i] ?? ""],
        },
        id,
      );
    }

    const idleMindId = await writeNote(
      window,
      "Idle Fourth Note",
      [{ text: "Idle Note with no active run of its own." }],
      { folderId },
    );

    // Start 3 independent conversations concurrently across the 3 Notes directly through the UI:
    // + stays disabled on the Note whose own conversation is running (real click does nothing),
    // and works from any other Note to start another concurrent run.
    for (let i = 0; i < 3; i += 1) {
      await openNote(window, mindIds[i] ?? "");
      if (i > 0) {
        const group = window.locator('[data-testid="tab-group"][data-focused]');
        const panel = group.getByTestId("note-ask-panel");
        if ((await panel.count()) === 0) {
          await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
          await expect(panel).toBeVisible();
        }
        const plus = panel.getByTestId("conversation-new-button");
        await expect(plus).not.toHaveAttribute("aria-disabled", "true");
        await pointAndClick(window, plus);
      }
      await sendInNote(window, `Run concurrent task for Note ${i + 1}`);
      await waitForStage(`n10-${i + 1}`, "running");

      if (i === 0) {
        // Real click on + in Note 1 (whose own conversation is running) must keep Note 1 running.
        const group1 = window.locator('[data-testid="tab-group"][data-focused]');
        const panel1 = group1.getByTestId("note-ask-panel");
        if ((await panel1.count()) === 0) {
          await pointAndClick(window, group1.getByTestId("note-ask-handle-toggle"));
          await expect(panel1).toBeVisible();
        }
        const plus1 = panel1.getByTestId("conversation-new-button");
        await expect(plus1).toHaveAttribute("aria-disabled", "true");
        await pointAndClick(window, plus1);
        await expect(group1.getByTestId("note-ask-stop")).toBeVisible();
        await expect(
          window.getByTestId("sidebar-conversations").getByTestId("conversation-live-dot"),
        ).toHaveCount(1);
      }
    }

    // All 3 running conversations show live dots in Sidebar Conversations and History popover.
    await expect(
      window.getByTestId("sidebar-conversations").getByTestId("conversation-live-dot"),
    ).toHaveCount(3, { timeout: 15_000 });
    const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');
    const panel = focusedGroup.getByTestId("note-ask-panel");
    if ((await panel.count()) === 0) {
      await pointAndClick(window, focusedGroup.getByTestId("note-ask-handle-toggle"));
      await expect(panel).toBeVisible();
    }
    await pointAndClick(window, panel.getByTestId("conversation-history-button"));
    const historyPop = window.getByTestId("note-history-popover");
    await expect(historyPop).toBeVisible();
    await expect(historyPop.getByTestId("conversation-live-dot")).toHaveCount(3, {
      timeout: 15_000,
    });
    await window.keyboard.press("Escape");

    // Idle 4th Note has no run of its own -> shows NO Stop button even while 3 other Notes run.
    await openNote(window, idleMindId);
    await expect(
      window.locator('[data-testid="tab-group"][data-focused]').getByTestId("note-ask-stop"),
    ).toHaveCount(0);

    // Stop in Note 2 stops ONLY Note 2 while Note 1 and Note 3 keep running untouched!
    await openNote(window, mindIds[1] ?? "");
    const note2Group = window.locator('[data-testid="tab-group"][data-focused]');
    const note2Stop = note2Group.getByTestId("note-ask-stop");
    await expect(note2Stop).toBeVisible();
    await pointAndClick(window, note2Stop);
    await waitTurnSettled(window, mindIds[1] ?? "", 0, 30_000);
    expect((await turnsOf(window, mindIds[1] ?? "")).at(-1)?.outcome).toBe("stopped");
    await expect(
      window.getByTestId("sidebar-conversations").getByTestId("conversation-live-dot"),
    ).toHaveCount(2, { timeout: 15_000 });

    // Confirm Note 1 and Note 3 still show their own Stop buttons, then restart Note 2 so all 3
    // complete their concurrent runs with zero cross-talk.
    await openNote(window, mindIds[0] ?? "");
    await expect(
      window.locator('[data-testid="tab-group"][data-focused]').getByTestId("note-ask-stop"),
    ).toBeVisible();
    await openNote(window, mindIds[2] ?? "");
    await expect(
      window.locator('[data-testid="tab-group"][data-focused]').getByTestId("note-ask-stop"),
    ).toBeVisible();

    await openNote(window, mindIds[1] ?? "");
    const note2RestartGroup = window.locator('[data-testid="tab-group"][data-focused]');
    const note2RestartPanel = note2RestartGroup.getByTestId("note-ask-panel");
    if ((await note2RestartPanel.count()) === 0) {
      await pointAndClick(window, note2RestartGroup.getByTestId("note-ask-handle-toggle"));
      await expect(note2RestartPanel).toBeVisible();
    }
    const note2Plus = note2RestartPanel.getByTestId("conversation-new-button");
    await expect(note2Plus).not.toHaveAttribute("aria-disabled", "true");
    await pointAndClick(window, note2Plus);
    const beforeNote2Restart = (await turnsOf(window, mindIds[1] ?? "")).length;
    await setGate("n10-2b", 0);
    await setScenario(
      {
        key: "n10-2b",
        mode: "concurrent-note",
        lang: "en",
        gated: true,
        marker: "ALPHA-NOTE-2",
        docIds: [docIds[1] ?? ""],
      },
      mindIds[1] ?? "",
    );
    await sendInNote(window, "Run concurrent task for Note 2 (after targeted stop)");
    await waitForStage("n10-2b", "running");
    await expect(
      window.getByTestId("sidebar-conversations").getByTestId("conversation-live-dot"),
    ).toHaveCount(3, { timeout: 15_000 });

    const t0 = Date.now();
    await Promise.all([setGate("n10-1", 1), setGate("n10-2b", 1), setGate("n10-3", 1)]);

    await waitTurnSettled(window, mindIds[0] ?? "", 0, 60_000);
    await waitTurnSettled(window, mindIds[1] ?? "", beforeNote2Restart, 60_000);
    await waitTurnSettled(window, mindIds[2] ?? "", 0, 60_000);
    const elapsedMs = Date.now() - t0;

    // Verify zero cross-talk: each Note matches its exact manifest and never contains the other two
    const n10Keys = ["n10-1", "n10-2b", "n10-3"] as const;
    for (let i = 0; i < 3; i += 1) {
      const id = mindIds[i] ?? "";
      const fp = await readSavedNoteFingerprint(window, id);
      fingerprints[id] = fp;
      const others = [1, 2, 3].filter((n) => n !== i + 1).map((n) => `ALPHA-NOTE-${n}`);
      expect(fp.blocks[0]).toBe(`Base text exclusive to Note ${i + 1}.`);
      for (const other of others) expect(fp.fullText).not.toContain(other);
      const n10Expected = readExpectedManifest<ExpectedNoteManifest>(scenarioDir, n10Keys[i] ?? "");
      assertNoteMatchesExpected(
        {
          ...fp,
          blocks: fp.blocks.slice(1),
          citations: fp.citations
            .filter((c) => c.blockIndex >= 1)
            .map((c) => ({ ...c, blockIndex: c.blockIndex - 1 })),
        },
        n10Expected.blocks,
      );
    }

    const mem = await measureMemory(app);
    recordMetric("N10_concurrent_3", { elapsedMs, memoryMB: mem.totalMB });
  } finally {
    await app.close();
  }

  // Restart and verify all 3 Notes persisted identically
  const relaunched = await launchStress(claude);
  try {
    await dismissChatSetup(relaunched.window);
    for (const id of mindIds) {
      await openNote(relaunched.window, id);
      expect(await readSavedNoteFingerprint(relaunched.window, id)).toEqual(fingerprints[id]);
    }
  } finally {
    await relaunched.app.close();
  }
});

test("N11: Note of 200 paragraphs (targeted edit, append with Citation, Undo, memory, frames, restart verified)", async () => {
  const claude = await installShim(bin);

  for (const lang of ["en", "zh"] as const) {
    const uiLang = lang === "zh" ? "zh-CN" : "en";
    const corpus = await writeFactCorpus(sources, lang);
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    let mindId = "";
    let beforeRestart: SavedNoteFingerprint | undefined;
    try {
      await dismissChatSetup(window);
      await setLanguage(window, uiLang);
      await setWindowSize(app, window, 1600, 950);

      const { folderId, docIds } = await setupFolderWithDocs(window, `N11-${lang}`, [
        corpus[0]?.path ?? "",
      ]);
      const paragraphs = buildTwoHundredParagraphs(lang);
      mindId = await writeNote(
        window,
        lang === "zh" ? "200 段长笔记压力测试" : "200-Paragraph Stress Note",
        paragraphs,
        { folderId },
      );

      const tOpen = Date.now();
      await openNote(window, mindId);
      await expect(frontMind(window).getByTestId("mind-editor").locator(":scope > p")).toHaveCount(
        200,
        { timeout: 30_000 },
      );
      const openMs = Date.now() - tOpen;

      await startFrameProbe(window);
      const edited100 =
        lang === "zh"
          ? "第 100 段（AI 定点更新）：第 100 监测点已完成季度核验并确认数据一致 {{H}}。"
          : "Paragraph 100 (AI targeted update): Checkpoint 100 passed quarterly verification {{H}}.";
      const appended201 =
        lang === "zh"
          ? "第 201 段（尾部追加总结）：全部 200 个监测点运行平稳 {{H}}。"
          : "Paragraph 201 (appended summary): All 200 checkpoints remained operational {{H}}.";

      await setScenario({
        key: `n11-${lang}`,
        mode: "propose-existing",
        lang,
        docIds,
        changes: [
          { paragraph: "¶100", text: edited100 },
          { paragraph: "¶end+", text: appended201 },
        ],
      });
      const tEdit = Date.now();
      const before = (await turnsOf(window, mindId)).length;
      await sendInNote(
        window,
        lang === "zh"
          ? "请更新第 100 段并在末尾追加总结段。"
          : "Update paragraph 100 and append a closing summary.",
      );
      await waitTurnSettled(window, mindId, before, 60_000);
      const editMs = Date.now() - tEdit;
      const frames = await stopFrameProbe(window);
      const mem = await measureMemory(app);

      // The window applies the change once the request has ended, so until then the saved Note holds
      // the old words beside the new ones (#1741).
      const old100 = lang === "zh" ? "第 100 段运营记录" : "Paragraph 100 operations record";
      await expect
        .poll(async () => (await readSavedNoteFingerprint(window, mindId)).fullText, {
          timeout: 15_000,
        })
        .not.toContain(old100);
      beforeRestart = await readSavedNoteFingerprint(window, mindId);
      const n11Manifest = readExpectedManifest<ExpectedChangesManifest>(scenarioDir, `n11-${lang}`);
      const n11ExpectedBlocks: ExpectedNoteBlock[] = paragraphs.map((p) => ({
        text: p.text,
        citations: [],
      }));
      const replaced100 = n11Manifest.changes[0]?.blocks[0];
      const appended = n11Manifest.changes[1]?.blocks[0];
      expect(replaced100).toBeTruthy();
      expect(appended).toBeTruthy();
      if (replaced100) n11ExpectedBlocks[99] = replaced100;
      if (appended) n11ExpectedBlocks.push(appended);
      assertNoteMatchesExpected(beforeRestart, n11ExpectedBlocks);

      // Undo the applied 2-part AI edit (verify 200 original paragraphs return), then Redo before restart.
      await pointAndClick(
        window,
        frontMind(window).getByTestId("mind-editor").locator(":scope > p").first(),
      );
      await window.keyboard.press("ControlOrMeta+z");
      await expect(frontMind(window).getByTestId("mind-editor").locator(":scope > p")).toHaveCount(
        200,
        { timeout: 15_000 },
      );
      const afterUndo = await readSavedNoteFingerprint(window, mindId);
      assertNoteIntegrity(afterUndo, {
        exactFragments: [old100],
        forbiddenFragments: [
          lang === "zh" ? "第 201 段（尾部追加总结）" : "Paragraph 201 (appended summary)",
        ],
      });
      expect(afterUndo.blocks.length).toBe(200);
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(frontMind(window).getByTestId("mind-editor").locator(":scope > p")).toHaveCount(
        201,
        { timeout: 15_000 },
      );
      beforeRestart = await readSavedNoteFingerprint(window, mindId);
      expect(beforeRestart.blocks.length).toBe(201);

      recordMetric(`N11_${lang}`, {
        openMs,
        editMs,
        blocks: beforeRestart.blocks.length,
        citations: beforeRestart.citations.length,
        frames,
        memoryMB: mem.totalMB,
      });
    } finally {
      await app.close();
    }

    const relaunched = await launchStress(claude);
    try {
      await dismissChatSetup(relaunched.window);
      await openNote(relaunched.window, mindId);
      expect(await readSavedNoteFingerprint(relaunched.window, mindId)).toEqual(beforeRestart);
    } finally {
      await relaunched.app.close();
    }
  }
});

test("N12: Ten long Transcripts as Documents (indexing, summary across all 10 with Citations, memory, restart verified)", async () => {
  const claude = await installShim(bin);

  for (const lang of ["en", "zh"] as const) {
    const uiLang = lang === "zh" ? "zh-CN" : "en";
    const transcripts = await writeTenLongTranscripts(sources, lang);
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    let mindId = "";
    let beforeRestart: SavedNoteFingerprint | undefined;
    try {
      await dismissChatSetup(window);
      await setLanguage(window, uiLang);
      await setWindowSize(app, window, 1600, 950);

      const tIdx = Date.now();
      const { folderId, docIds } = await setupFolderWithDocs(
        window,
        `N12-Transcripts-${lang}`,
        transcripts.map((d) => d.path),
      );
      const indexMs = Date.now() - tIdx;

      mindId = await writeNote(
        window,
        lang === "zh" ? "十份访谈转写汇总" : "Ten Transcripts Summary Note",
        [],
        { folderId },
      );
      await openNote(window, mindId);

      await setScenario({
        key: `n12-${lang}`,
        mode: "ten-transcripts-summary",
        lang,
        docIds,
      });
      const tRun = Date.now();
      const before = (await turnsOf(window, mindId)).length;
      await sendInNote(
        window,
        lang === "zh"
          ? "请综合十份访谈转写稿并写入完整摘要与引用。"
          : "Summarize all ten interview transcripts into this Note with Citations.",
      );
      await waitTurnSettled(window, mindId, before, 90_000);
      const afterWriteN12 = await readSavedNoteFingerprint(window, mindId);
      const n12Expected = readExpectedManifest<ExpectedNoteManifest>(scenarioDir, `n12-${lang}`);
      assertNoteMatchesExpected(afterWriteN12, n12Expected.blocks);

      await checkAndCiteInNote(
        window,
        lang === "zh" ? "核对这篇笔记。" : "Check this Note against my Documents.",
        { timeout: 90_000 },
      );
      const runMs = Date.now() - tRun;
      const mem = await measureMemory(app);

      beforeRestart = await readSavedNoteFingerprint(window, mindId);
      expect(beforeRestart.blocks).toEqual(afterWriteN12.blocks);
      expect(beforeRestart.citations.length).toBe(10);
      expect(new Set(beforeRestart.citations.map((c) => c.documentId)).size).toBe(10);
      expect(beforeRestart.citations.every((c) => c.check === "found")).toBe(true);

      recordMetric(`N12_scripted_${lang}`, {
        indexMs,
        runMs,
        citations: beforeRestart.citations.length,
        memoryMB: mem.totalMB,
      });
    } finally {
      await app.close();
    }

    const relaunched = await launchStress(claude);
    try {
      await dismissChatSetup(relaunched.window);
      await openNote(relaunched.window, mindId);
      expect(await readSavedNoteFingerprint(relaunched.window, mindId)).toEqual(beforeRestart);
    } finally {
      await relaunched.app.close();
    }
  }
});

test("N13 & N14: Quit & restart mid-run (graceful + hard exit) and SIGKILL on AI child process recover cleanly", async () => {
  const claude = await installShim(bin);
  const corpus = await writeFactCorpus(sources, "en");
  const baseText = "Committed base text that must survive mid-run quits and killed AI processes.";
  const leakedToken = "LEAKED-MID-QUIT-N13";

  // Part 1: Graceful quit mid-write while streamed draft is visible
  let mindId = "";
  let docIds: string[] = [];
  let fpRecovered: SavedNoteFingerprint | null = null;
  {
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1600, 950);
      const setup = await setupFolderWithDocs(window, "N13-N14", [corpus[0]?.path ?? ""]);
      docIds = setup.docIds;
      mindId = await writeNote(window, "Crash Recovery Note", [{ text: baseText }], {
        folderId: setup.folderId,
      });
      await openNote(window, mindId);

      await setGate("n13-quit", 0);
      await setScenario({
        key: "n13-quit",
        mode: "gate-mid-write",
        lang: "en",
        draftText: `${leakedToken} streamed draft before app quit.`,
      });
      await sendInNote(window, "Write draft then quit mid-write");
      await waitForStage("n13-quit", "mid-write");
      await expect(window.locator('[data-testid="streamed-draft"]')).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      // Quit mid-run!
      await app.close();
    }
  }

  // Relaunch after mid-run quit: no stuck "working" state, zero leaked draft, next run succeeds
  {
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1600, 950);
      await openNote(window, mindId);

      // Must NOT be stuck in working state
      const turnsAfterQuit = await turnsOf(window, mindId);
      const stuckWorking = turnsAfterQuit.filter((t) => t.outcome === "working");
      expect(stuckWorking.length, "Turn must not remain stuck in 'working' after restart").toBe(0);

      const fpAfterQuit = await readSavedNoteFingerprint(window, mindId);
      assertNoteIntegrity(fpAfterQuit, {
        exactFragments: [baseText],
        forbiddenFragments: [leakedToken],
      });

      // Part 1B: Hard exit (SIGKILL on the Electron main process PID mid-write)
      const hardLeakedToken = "LEAKED-HARD-KILL-N13";
      await setGate("n13-hard", 0);
      await setScenario({
        key: "n13-hard",
        mode: "gate-mid-write",
        lang: "en",
        draftText: `${hardLeakedToken} streamed draft before hard SIGKILL.`,
      });
      await sendInNote(window, "Write draft then hard-kill app mid-write");
      await waitForStage("n13-hard", "mid-write");
      await expect(window.locator('[data-testid="streamed-draft"]')).toBeVisible({
        timeout: 15_000,
      });
      const appPid = app.process().pid;
      expect(appPid).toBeTruthy();
      if (appPid) process.kill(appPid, "SIGKILL");
      await app.close().catch(() => {});
    } finally {
      await app.close().catch(() => {});
    }
  }

  // Reproduce a cut-short 0-byte process record left behind by a hard crash: endLeftRuns on startup
  // must skip it cleanly (warn, never throw) and remove it.
  const runningDir = join(
    conversationsFolder({
      dataDir,
      real: await realpath(dataDir),
      linked: false,
      isDefault: false,
      appData: appDataFolder(process.platform, home, process.env),
    }),
    RUNNING,
  );
  await mkdir(runningDir, { recursive: true });
  const corruptRecordPath = join(runningDir, "999999.json");
  await writeFile(corruptRecordPath, "");

  // Relaunch after hard exit + cut-short record: zero stuck turns, corrupt record cleaned, zero leak
  {
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1600, 950);
      await openNote(window, mindId);

      await expect.poll(() => existsSync(corruptRecordPath), { timeout: 15_000 }).toBe(false);

      const turnsAfterHardQuit = await turnsOf(window, mindId);
      const stuckAfterHard = turnsAfterHardQuit.filter((t) => t.outcome === "working");
      expect(stuckAfterHard.length, "Turn must not remain stuck in 'working' after hard exit").toBe(
        0,
      );

      const fpAfterHardQuit = await readSavedNoteFingerprint(window, mindId);
      assertNoteIntegrity(fpAfterHardQuit, {
        exactFragments: [baseText],
        forbiddenFragments: [leakedToken, "LEAKED-HARD-KILL-N13"],
      });

      // N14: Start a new turn and SIGKILL the AI child process mid-run!
      await setGate("n14-kill", 0);
      await setScenario({ key: "n14-kill", mode: "gate-before-first-word", lang: "en" });
      const beforeKill = (await turnsOf(window, mindId)).length;
      await sendInNote(window, "Run that will have its AI child process killed");
      await waitForStage("n14-kill", "before-first-word");
      const childPid = await readRecordedPid("n14-kill");
      process.kill(childPid, "SIGKILL");

      await waitTurnSettled(window, mindId, beforeKill, 30_000);
      const turnsAfterKill = await turnsOf(window, mindId);
      expect(turnsAfterKill.at(-1)?.outcome).not.toBe("working");

      // Next request after SIGKILL must succeed cleanly!
      await setScenario({
        key: "n14-recover",
        mode: "three-point-summary",
        lang: "en",
        docIds,
        append: true,
      });
      const beforeRecover = (await turnsOf(window, mindId)).length;
      await sendInNote(window, "Recover and write three-point summary");
      await waitTurnSettled(window, mindId, beforeRecover, 30_000);

      fpRecovered = await readSavedNoteFingerprint(window, mindId);
      const n14Expected = readExpectedManifest<ExpectedNoteManifest>(scenarioDir, "n14-recover");
      expect(fpRecovered.blocks[0]).toBe(baseText);
      expect(fpRecovered.fullText).not.toContain(leakedToken);
      expect(fpRecovered.fullText).not.toContain("LEAKED-HARD-KILL-N13");
      assertNoteMatchesExpected(
        {
          ...fpRecovered,
          blocks: fpRecovered.blocks.slice(1),
          citations: fpRecovered.citations
            .filter((c) => c.blockIndex >= 1)
            .map((c) => ({ ...c, blockIndex: c.blockIndex - 1 })),
        },
        n14Expected.blocks,
      );

      recordMetric("N13_N14", {
        stuckAfterHardQuit: stuckAfterHard.length,
        sigkillRecovered: true,
      });
    } finally {
      await app.close();
    }
  }

  // Final restart after N14 recovery: verify the recovered Yjs Note persisted identically
  {
    const { app, window } = await launchStress(claude);
    try {
      await dismissChatSetup(window);
      await openNote(window, mindId);
      expect(await readSavedNoteFingerprint(window, mindId)).toEqual(fpRecovered);
    } finally {
      await app.close();
    }
  }
});

test("N15 & N16: AI missing, signed out, service error, network drop, and asking/failed UI captures (EN & ZH, 1100/1600)", async () => {
  const claude = await installShim(bin);
  const corpus = await writeFactCorpus(sources, "en");
  const baseText = "Intact Note paragraph during all AI fault conditions.";

  // Part A: Signed out, service error, network drop, and permission-ask UI captures
  {
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, "en");
      await setWindowSize(app, window, 1600, 950);
      const { folderId } = await setupFolderWithDocs(window, "N15-N16", [corpus[0]?.path ?? ""]);
      const mindId = await writeNote(window, "Fault Tolerance Note", [{ text: baseText }], {
        folderId,
      });
      await openNote(window, mindId);
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const input = group.getByTestId("note-ask-input");
      const problem = group.getByTestId("note-ask-problem");

      // Permission ask card capture (EN/ZH, 1100/1600, light/dark) — Rulings 8 & 9:
      // wait past the 400ms anti-accidental-press guard so Allow once shows full primary fill,
      // and verify no duplicate orange dot in the card title.
      await setScenario({ key: "ui-ask", mode: "ask-permission", lang: "en" });
      await sendInNote(window, "Check report folder");
      const askCard = window.getByTestId("own-ask-card");
      await expect(askCard).toBeVisible({ timeout: 20_000 });
      await expect(askCard).not.toHaveAttribute("data-answers-wait", "true", { timeout: 5_000 });
      await expect(askCard.locator(".approval-dot")).toHaveCount(0);
      expect(
        await askCard
          .getByTestId("own-ask-once")
          .evaluate((el) => Number(getComputedStyle(el).opacity)),
      ).toBe(1);
      await captureStateMatrix(app, window, {
        name: "n15-asking-card",
        caseId: "N15",
        state: "Permission ask card waiting for User answer (after 400ms guard)",
        notes:
          "Compare ask card controls, single status dot, primary Allow once vs quiet Deny, 1100px vs 1600px, EN/ZH, light/dark.",
        restore: { width: 1600, height: 950, lang: "en", theme: "light" },
      });
      await pointAndClick(window, window.getByTestId("own-ask-deny"));
      await waitTurnSettled(window, mindId, 0);

      // Ruling 8: 4-answer ask card fits cleanly at 1100px in EN & ZH
      await setScenario({ key: "ui-ask-4", mode: "ask-permission", lang: "en", fourAnswers: true });
      const beforeAsk4 = (await turnsOf(window, mindId)).length;
      await sendInNote(window, "Check report folder with lasting options");
      await expect(askCard).toBeVisible({ timeout: 20_000 });
      await expect(askCard).not.toHaveAttribute("data-answers-wait", "true", { timeout: 5_000 });
      for (const testLang of ["en", "zh-CN"] as const) {
        await setLanguage(window, testLang);
        await setWindowSize(app, window, 1100, 800);
        const cardBox = await askCard.boundingBox();
        const btnBoxes = await askCard
          .locator('[data-testid="own-ask-answers"] button:not([hidden])')
          .evaluateAll((els) =>
            els.map((el) => {
              const r = el.getBoundingClientRect();
              return { left: r.left, right: r.right, width: r.width, height: r.height };
            }),
          );
        expect(btnBoxes.length).toBeGreaterThanOrEqual(3);
        expect(cardBox).toBeTruthy();
        if (cardBox) {
          for (const b of btnBoxes) {
            expect(b.left).toBeGreaterThanOrEqual(cardBox.x - 1);
            expect(b.right).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
            expect(b.right).toBeLessThanOrEqual(1100);
          }
        }
      }
      await setLanguage(window, "en");
      await setWindowSize(app, window, 1600, 950);
      await pointAndClick(window, window.getByTestId("own-ask-deny"));
      await waitTurnSettled(window, mindId, beforeAsk4);

      // Signed out
      await setControl({ signedOut: true });
      await setScenario({ key: "n15-signed-out", mode: "signed-out", lang: "en" });
      await sendInNote(window, "Draft while signed out");
      await expect(problem).toBeVisible({ timeout: 20_000 });
      await captureStateMatrix(app, window, {
        name: "n15-signed-out-error",
        caseId: "N15",
        state: "Inline signed-out problem line with action, unsent words kept",
        notes: "Check plain language in EN/ZH, no mechanism jargon, clear action link, light/dark.",
        restore: { width: 1600, height: 950, lang: "en", theme: "light" },
      });

      // Reset auth, test service error
      await setControl({});
      await setScenario({ key: "n15-error", mode: "service-error", lang: "en" });
      const beforeErr = (await turnsOf(window, mindId)).length;
      await sendInNote(window, "Draft during service error");
      await waitTurnSettled(window, mindId, beforeErr);
      await expect(
        problem.or(group.locator('[data-testid="note-ask-pill"][data-state="failed"]')).first(),
      ).toBeVisible({
        timeout: 15_000,
      });

      // N16: Network drop mid-run
      await setScenario({ key: "n16-net", mode: "network-drop", lang: "en" });
      const beforeNet = (await turnsOf(window, mindId)).length;
      await sendInNote(window, "Draft when network drops");
      await waitTurnSettled(window, mindId, beforeNet);
      await expect(
        problem.or(group.locator('[data-testid="note-ask-pill"][data-state="failed"]')).first(),
      ).toBeVisible({
        timeout: 15_000,
      });

      // Recovery once network returns
      await setScenario({
        key: "n16-ok",
        mode: "plain-reply",
        lang: "en",
        reply: "Network recovered cleanly.",
      });
      const beforeOk = (await turnsOf(window, mindId)).length;
      await input.fill("");
      await sendInNote(window, "Confirm recovery");
      await waitTurnSettled(window, mindId, beforeOk);
      await expect(group.getByTestId("note-ask-pill-open")).toContainText(
        "Network recovered cleanly.",
      );

      // Note remained untouched throughout all faults
      const fp = await readSavedNoteFingerprint(window, mindId);
      assertNoteIntegrity(fp, { exactFragments: [baseText] });
    } finally {
      await app.close();
    }
  }

  // Part B: Missing binary on the VERY FIRST cold request after launch/restart (Ruling 4: no warm turn)
  {
    const { app, window } = await launchStress(claude);
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1600, 950);
      const { folderId } = await setupFolderWithDocs(window, "N15-Missing", [
        corpus[0]?.path ?? "",
      ]);
      const mindId = await writeNote(window, "Missing AI Note", [{ text: baseText }], {
        folderId,
      });
      await openNote(window, mindId);
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const input = group.getByTestId("note-ask-input");
      const problem = group.getByTestId("note-ask-problem");
      await expect(input).toBeVisible();

      // Remove binary BEFORE any warm turn ever ran (cold first request after restart):
      // words must stay in the input and inline problem must show instead of link fallback.
      await rm(claude, { force: true });
      await sendInNote(window, "Request with missing binary");
      await expect(problem).toBeVisible({ timeout: 20_000 });
      await expect(problem).toContainText("isn’t installed");
      await expect(input).toHaveValue("Request with missing binary");

      await setLanguage(window, "zh-CN");
      await expect(problem).toContainText("尚未安装");
      await expect(input).toHaveValue("Request with missing binary");

      recordMetric("N15_N16_scripted", {
        missingHandled: true,
        signedOutHandled: true,
        serviceErrorHandled: true,
        networkDropHandled: true,
        recovered: true,
      });
    } finally {
      await app.close();
    }
  }
});

test("M1: Motion audit across Note moments (small & stress content, layout-prop check, dropped frames, reduced motion, idle CPU)", async () => {
  const claude = await installShim(bin);
  const corpus = await writeFactCorpus(sources, "en");
  const { app, window } = await launchStress(claude);
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 950);

    const { folderId, docIds } = await setupFolderWithDocs(window, "M1-Motion", [
      corpus[0]?.path ?? "",
    ]);
    const smallNoteId = await writeNote(
      window,
      "Small Motion Note",
      [
        {
          text: "First small paragraph for motion check with enough words to count as user writing.",
        },
        { text: "Second small paragraph for motion check covering harbour dispatch operations." },
        { text: "Third small paragraph for motion check covering cold-chain transfer schedules." },
        { text: "Fourth small paragraph for motion check covering shore-power berth readiness." },
        {
          text: "Fifth small paragraph for motion check covering annual safety inspection audits.",
        },
      ],
      { folderId },
    );
    const bigNoteId = await writeNote(
      window,
      "200-Paragraph Motion Stress Note",
      buildTwoHundredParagraphs("en"),
      { folderId },
    );

    await openNote(window, smallNoteId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');

    // Seed one turn so conversation handle exists
    await setScenario({
      key: "m1-seed",
      mode: "plain-reply",
      lang: "en",
      reply: "Ready for motion audit.",
    });
    await sendInNote(window, "Seed conversation");
    await waitTurnSettled(window, smallNoteId, 0);

    // 1. Upward conversation panel open/close (small, median of 3 runs)
    const upwardSmall = await measureMotionMomentMedian(
      window,
      "conversation_upward_toggle",
      "small",
      async () => {
        await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
        await expect(group.getByTestId("note-ask-panel")).toBeVisible();
      },
      async () => {
        await pointAndClick(window, group.getByTestId("conversation-name"));
        await pointAndClick(window, window.getByTestId("note-ask-fold"));
        await expect(group.getByTestId("note-ask-panel")).toBeHidden();
      },
    );

    // 2. Move conversation to left column (small, median of 3 runs) & capture left column UI still!
    const toColumnSmall = await measureMotionMomentMedian(
      window,
      "conversation_move_left",
      "small",
      async () => {
        await pointAndClick(window, group.getByTestId("conversation-name"));
        await pointAndClick(window, window.getByTestId("conversation-move-left"));
        await expect(window.getByTestId("note-column")).toBeVisible();
      },
      async () => {
        await pointAndClick(
          window,
          window.getByTestId("note-column").getByTestId("conversation-name"),
        );
        await pointAndClick(window, window.getByTestId("conversation-move-down"));
        await expect(group.getByTestId("note-ask-panel")).toBeVisible();
      },
    );
    await captureStateMatrix(app, window, {
      name: "m1-left-column",
      caseId: "N1",
      state: "Conversation docked in left column beside Note",
      notes:
        "Compare left column width (315-430px), pane order (sidebar | conversation | page), and controls vs reference.",
      restore: { width: 1600, height: 950, lang: "en", theme: "light" },
    });

    // Move back down to upward panel
    await pointAndClick(window, window.getByTestId("note-column").getByTestId("conversation-name"));
    await pointAndClick(window, window.getByTestId("conversation-move-down"));
    await expect(group.getByTestId("note-ask-panel")).toBeVisible();

    const toggleSidebar = async () => {
      await pointAndClick(
        window,
        window.locator('[aria-label="Hide sidebar"], [aria-label="Show sidebar"]').first(),
      );
    };

    // 3. Sidebar hide & show (small, median of 3 runs)
    const sidebarSmall = await measureMotionMomentMedian(
      window,
      "sidebar_toggle",
      "small",
      toggleSidebar,
      toggleSidebar,
    );
    await toggleSidebar();

    // 4. Proposal accept & Undo motion (small, median of 3 runs) — rewrite all 5 paragraphs (>50% user text -> waiting card)
    await setScenario({
      key: "m1-prop",
      mode: "propose-existing",
      lang: "en",
      docIds,
      changes: [
        { paragraph: "¶1", text: "First paragraph revised for motion check {{H}}." },
        { paragraph: "¶2", text: "Second paragraph revised for motion check." },
        { paragraph: "¶3", text: "Third paragraph revised for motion check." },
        { paragraph: "¶4", text: "Fourth paragraph revised for motion check." },
        { paragraph: "¶5", text: "Fifth paragraph revised for motion check." },
      ],
    });
    const beforeProp = (await turnsOf(window, smallNoteId)).length;
    await sendInNote(window, "Revise both paragraphs");
    await waitTurnSettled(window, smallNoteId, beforeProp);
    await expect(window.getByTestId("change-card").first()).toBeVisible({ timeout: 15_000 });
    const acceptSmall = await measureMotionMomentMedian(
      window,
      "proposal_accept",
      "small",
      async () => {
        const beforeCardCount = await window.getByTestId("change-card").count();
        await pointAndClick(
          window,
          window.getByTestId("change-card").first().getByTestId("change-accept"),
        );
        await expect(window.getByTestId("change-card")).toHaveCount(beforeCardCount - 1);
      },
    );

    // 5. Switch to 200-paragraph stress Note: measure sidebar toggle under stress (median of 3 runs)
    await openNote(window, bigNoteId);
    await expect(frontMind(window).getByTestId("mind-editor").locator(":scope > p")).toHaveCount(
      200,
      { timeout: 30_000 },
    );

    const sidebarStress = await measureMotionMomentMedian(
      window,
      "sidebar_toggle",
      "stress",
      toggleSidebar,
      toggleSidebar,
    );
    await toggleSidebar();

    // 6. Reduced motion check (emulateMedia reducedMotion: reduce, median of 3 runs)
    await window.emulateMedia({ reducedMotion: "reduce" });
    const sidebarReduced = await measureMotionMomentMedian(
      window,
      "sidebar_toggle",
      "reduced-motion",
      toggleSidebar,
      toggleSidebar,
    );
    await window.emulateMedia({ reducedMotion: "no-preference" });
    await toggleSidebar();

    // 7. Tab drag across drop zones (.tab-drop-zone must animate zero layout properties, median of 3 runs)
    await newMind(window);
    await window.keyboard.type("Drag Tab A");
    await newMind(window);
    await window.keyboard.type("Drag Tab B");
    await window.keyboard.press("ControlOrMeta+Alt+Backslash");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    const tabDrag = await measureMotionMomentMedian(
      window,
      "tab_drop_zone_drag",
      "small",
      async () => {
        const tab = window
          .getByTestId("tab-group")
          .nth(0)
          .getByRole("tab")
          .filter({ has: window.getByTestId("tab-title").getByText("Drag Tab A") });
        const targetBody = window.getByTestId("tab-group").nth(1).locator("[data-group-body]");
        const bodyBox = await targetBody.boundingBox();
        if (!bodyBox) throw new Error("Missing group body for drag measurement");
        const midY = bodyBox.y + bodyBox.height / 2;
        await dragTabTo(window, tab, { x: bodyBox.x + 40, y: midY }, async () => {
          await expect(window.getByTestId("tab-drop-zone")).toHaveAttribute("data-zone", "left");
          await window.mouse.move(bodyBox.x + bodyBox.width / 2, midY, { steps: 10 });
          await expect(window.getByTestId("tab-drop-zone")).toHaveAttribute("data-zone", "center");
          await window.mouse.move(bodyBox.x + bodyBox.width - 40, midY, { steps: 10 });
          await expect(window.getByTestId("tab-drop-zone")).toHaveAttribute("data-zone", "right");
          await window.mouse.move(bodyBox.x + bodyBox.width / 2, midY, { steps: 10 });
          await expect(window.getByTestId("tab-drop-zone")).toHaveAttribute("data-zone", "center");
          await window.mouse.move(bodyBox.x + 40, midY, { steps: 10 });
          await expect(window.getByTestId("tab-drop-zone")).toHaveAttribute("data-zone", "left");
        });
      },
      async () => {
        const movedTab = window
          .getByRole("tab")
          .filter({ has: window.getByTestId("tab-title").getByText("Drag Tab A") });
        const homeBody = window.getByTestId("tab-group").nth(0).locator("[data-group-body]");
        const homeBox = await homeBody.boundingBox();
        if (!homeBox) throw new Error("Missing group 0 body to reset drag tab");
        await dragTabTo(window, movedTab, {
          x: homeBox.x + homeBox.width / 2,
          y: homeBox.y + homeBox.height / 2,
        });
        await expect(window.getByTestId("tab-group")).toHaveCount(2);
      },
    );

    // 8. Idle CPU & active animation loops check at rest
    const idle = await measureIdleCpuAndLoops(app, window);

    const moments = [
      upwardSmall,
      toColumnSmall,
      sidebarSmall,
      acceptSmall,
      sidebarStress,
      sidebarReduced,
      tabDrag,
    ];
    recordMetric("M1_motion_summary", {
      upwardSmallLayoutProps: upwardSmall.layoutPropsAnimated,
      upwardSmallP95Ms: upwardSmall.frames.p95Ms,
      upwardSmallDropped: upwardSmall.frames.droppedOver32ms,
      upwardSmallLongTasks: upwardSmall.longTasks,
      toColumnSmallLayoutProps: toColumnSmall.layoutPropsAnimated,
      toColumnSmallP95Ms: toColumnSmall.frames.p95Ms,
      toColumnSmallDropped: toColumnSmall.frames.droppedOver32ms,
      toColumnSmallLongTasks: toColumnSmall.longTasks,
      sidebarSmallLayoutProps: sidebarSmall.layoutPropsAnimated,
      sidebarSmallP95Ms: sidebarSmall.frames.p95Ms,
      sidebarSmallDropped: sidebarSmall.frames.droppedOver32ms,
      sidebarSmallLongTasks: sidebarSmall.longTasks,
      acceptSmallLayoutProps: acceptSmall.layoutPropsAnimated,
      acceptSmallP95Ms: acceptSmall.frames.p95Ms,
      acceptSmallDropped: acceptSmall.frames.droppedOver32ms,
      acceptSmallLongTasks: acceptSmall.longTasks,
      sidebarStressLayoutProps: sidebarStress.layoutPropsAnimated,
      sidebarStressP95Ms: sidebarStress.frames.p95Ms,
      sidebarStressDropped: sidebarStress.frames.droppedOver32ms,
      sidebarStressLongTasks: sidebarStress.longTasks,
      sidebarReducedAnimations: sidebarReduced.animations,
      sidebarReducedP95Ms: sidebarReduced.frames.p95Ms,
      sidebarReducedDropped: sidebarReduced.frames.droppedOver32ms,
      sidebarReducedLongTasks: sidebarReduced.longTasks,
      tabDragLayoutProps: tabDrag.layoutPropsAnimated,
      tabDragDropped: tabDrag.frames.droppedOver32ms,
      tabDragMaxMs: tabDrag.frames.maxMs,
      tabDragP95Ms: tabDrag.frames.p95Ms,
      tabDragLongTasks: tabDrag.longTasks,
      idle,
    });
    recordMotionMetricsSummary(
      "Motion (stress:note M1)",
      moments.map((m) => ({
        moment: m.moment,
        scale: m.scale,
        p95Ms: m.frames.p95Ms,
        maxMs: m.frames.maxMs,
        droppedFrames: m.frames.droppedOver32ms,
        longTasks: m.longTasks,
        longTaskTotalMs: m.longTaskTotalMs,
      })),
    );

    expect(upwardSmall.layoutPropsAnimated).toEqual([]);
    expect(toColumnSmall.layoutPropsAnimated).toEqual([]);
    expect(sidebarSmall.layoutPropsAnimated).toEqual([]);
    expect(acceptSmall.layoutPropsAnimated).toEqual([]);
    expect(sidebarStress.layoutPropsAnimated).toEqual([]);
    expect(tabDrag.layoutPropsAnimated).toEqual([]);
    expect(sidebarReduced.animations).toEqual([]);
    assertDisplayFrameBudget(() => {
      expect(upwardSmall.frames.p95Ms).toBeLessThan(32);
      expect(upwardSmall.frames.droppedOver32ms).toBeLessThanOrEqual(1);
      expect(toColumnSmall.frames.p95Ms).toBeLessThan(32);
      expect(sidebarSmall.frames.droppedOver32ms).toBe(0);
      expect(acceptSmall.frames.droppedOver32ms).toBe(0);
      expect(sidebarStress.frames.droppedOver32ms).toBe(0);
      expect(sidebarReduced.frames.droppedOver32ms).toBe(0);
      expect(tabDrag.frames.p95Ms).toBeLessThan(32);
    });
    expect(idle.activeAnimations).toBe(0);
    expect(idle.totalCpuPercent).toBeLessThan(2);
  } finally {
    await app.close();
  }
});

// protects=typing in a 500-sentence Note with Citations stays responsive while Check runs on that Note, in another Note during Check, and while AI streams into that Note; fails_when=Check or AI writing stalls per-key latency beyond the target
test("T1 — Typing in a 500-sentence Note stays responsive during Check and AI writing", async () => {
  test.setTimeout(360_000);
  await runTypingDuringCheckStress({ dataDir, sources, home, bin, scenarioDir });
});
