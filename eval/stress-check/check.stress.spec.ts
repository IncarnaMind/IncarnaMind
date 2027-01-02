import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { chmod, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openFromAllByKey } from "../../e2e/all";
import {
  acceptPlainTextKeys,
  blocksUpdate,
  claudeCodeInHome,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  mindNode,
  noteCheck,
  openDocumentAt,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "../../e2e/app";
import type { CitationAttributes, CoreBridge, Document } from "../../src/core/api";
import {
  build30SlideDeck,
  build50PageWordReport,
  build300PageReferencePdf,
  build1200RowWorkbook,
  buildReferenceCorpus,
  buildReportPdfFor300PageLib,
  buildSmallReferencePdf,
  buildTruthNote,
  sampleProcessTreeMemory,
  type TruthSentence,
} from "./fixtures";
import {
  assertOnScreenFileDomMarks,
  assertOnScreenFileListMarks,
  assertOnScreenNoteMarks,
  assertTruthSentenceBySentence,
  expectedStateOf,
  type OnScreenDomMark,
  readMindSentenceMarks,
  readOnScreenFileDomMarks,
} from "./truthCheck";

const RESULTS_DIR = resolve(__dirname, "..", "results");
mkdirSync(RESULTS_DIR, { recursive: true });
const METRICS_FILE = join(RESULTS_DIR, "stress-check-metrics.jsonl");
const STRESS_OWN_AI = resolve(__dirname, "stressOwnAi.mjs");

function recordMetric(entry: Record<string, unknown>) {
  appendFileSync(METRICS_FILE, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

interface StressHarness {
  dataDir: string;
  sources: string;
  home: string;
  bin: string;
  configPath: string;
  logPath: string;
  holdPath: string;
}

async function createHarness(): Promise<StressHarness> {
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  const home = await realpath(await createDataFolder());
  const bin = await realpath(await createDataFolder());
  const configPath = join(bin, "stress-config.json");
  const logPath = join(bin, "stress-own-ai.jsonl");
  const holdPath = join(bin, "stress-hold");
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${STRESS_OWN_AI}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
  await claudeCodeInHome(home);
  return { dataDir, sources, home, bin, configPath, logPath, holdPath };
}

async function cleanupHarness(h: StressHarness) {
  for (const folder of [h.dataDir, h.sources, h.home, h.bin]) {
    await removeDataFolder(folder);
  }
}

function writeStressConfig(
  h: StressHarness,
  cfg: {
    mode: "normal" | "slow-batch" | "fail-halfway" | "signed-out";
    batchDelayMs?: number;
    holdFile?: string;
    truth: TruthSentence[];
  },
) {
  writeFileSync(
    h.configPath,
    JSON.stringify({
      mode: cfg.mode,
      batchDelayMs: cfg.batchDelayMs ?? 0,
      holdFile: cfg.holdFile,
      logFile: h.logPath,
      truth: cfg.truth.map((t) => ({
        match: t.text,
        verdict:
          t.expected === "not-found"
            ? "not found"
            : t.expected === "own-view"
              ? "own view"
              : t.expected,
        sourceQuote: t.sourceQuote,
        wrongFragment: t.wrongFragment,
        rightFragment: t.rightFragment,
      })),
    }),
  );
}

function readAiLog(h: StressHarness): Record<string, unknown>[] {
  if (!existsSync(h.logPath)) return [];
  return readFileSync(h.logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function setupFolderAndAgent(
  window: Page,
  folderName: string,
  docPaths: string[],
): Promise<{ folderId: string; pairingId: string; docs: Document[] }> {
  const made = await window.evaluate(
    async ({ name, files }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name, description: "Stress test folder" });
      await bridge.addDocuments(files, { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      const agent = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
      });
      return { folderId: folder.id, pairingId: agent.pairing.id };
    },
    { name: folderName, files: docPaths },
  );
  await expectReadyDocuments(window, docPaths.length);
  const docs = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  return { ...made, docs };
}

/** Reads every claim-mark in the current Note editor and counts them by data-check state. */
async function readMarkCounts(window: Page): Promise<Record<string, number>> {
  return window.evaluate(() => {
    const counts: Record<string, number> = {};
    for (const el of document.querySelectorAll('[data-testid="claim-mark"]')) {
      const state = el.getAttribute("data-check") ?? "unknown";
      counts[state] = (counts[state] ?? 0) + 1;
    }
    return counts;
  });
}

function expectedCountsOf(truth: TruthSentence[]): Record<string, number> {
  const expected: Record<string, number> = {};
  for (const t of truth) {
    const key = t.expected === "not-found" ? "unsupported" : t.expected;
    expected[key] = (expected[key] ?? 0) + 1;
  }
  return expected;
}

/**
 * Runs a Note Check from clicking the Check button to completion, measuring:
 * - ttfaMs: time from click to first visible claim-mark
 * - totalMs: time from click until button leaves "checking" and all marks settle
 */
async function runNoteCheckAndTime(
  window: Page,
  expectedMarkCount: number,
  timeoutMs = 180_000,
): Promise<{ ttfaMs: number; totalMs: number; counts: Record<string, number> }> {
  const button = noteCheck(window);
  await expect(button).toBeVisible();
  const startedAt = Date.now();
  await pointAndClick(window, button);

  await expect
    .poll(
      async () =>
        window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"]:not([data-check="checking"])')
              .length,
        ),
      { timeout: timeoutMs, intervals: [50, 100, 200] },
    )
    .toBeGreaterThan(0);
  const ttfaMs = Date.now() - startedAt;

  await expect
    .poll(
      async () => {
        const state = await button.getAttribute("data-state");
        const settled = await window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"]:not([data-check="checking"])')
              .length,
        );
        return state !== "checking" && settled >= expectedMarkCount;
      },
      { timeout: timeoutMs, intervals: [100, 250] },
    )
    .toBe(true);
  const totalMs = Date.now() - startedAt;
  const counts = await readMarkCounts(window);
  return { ttfaMs, totalMs, counts };
}

test.describe("Check stress suite (Cases 1-3, 5-17)", () => {
  test("Cases 1-3: Everyday Note Check (EN 1440 & zh-CN 900), four Marks, Passage jump & non-existent page Citation", async () => {
    for (const cfg of [
      { lang: "en" as const, width: 1440, height: 900, caseId: "case-1-everyday-en" },
      { lang: "zh-CN" as const, width: 900, height: 700, caseId: "case-2-everyday-zh" },
    ]) {
      const h = await createHarness();
      const corpusPath = join(
        h.sources,
        cfg.lang === "zh-CN" ? "港务总账.md" : "Maritime Ledger.md",
      );
      const pdfPath = join(h.sources, cfg.lang === "zh-CN" ? "港务年报.pdf" : "Harbour Ledger.pdf");
      await writeFile(corpusPath, buildReferenceCorpus(cfg.lang, 20));
      await writeFile(pdfPath, buildSmallReferencePdf(cfg.lang));

      const truth = buildTruthNote(10, cfg.lang);
      writeStressConfig(h, { mode: "normal", truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, cfg.width, cfg.height);
        await setLanguage(window, cfg.lang);
        const { folderId, docs } = await setupFolderAndAgent(window, "Everyday Check", [
          corpusPath,
          pdfPath,
        ]);

        const pdfDoc = docs.find((d) => d.kind === "pdf");
        expect(pdfDoc).toBeDefined();

        const mindId = await writeNote(
          window,
          cfg.lang === "zh-CN" ? "日常核对笔记" : "Everyday Check Note",
          truth.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);

        // Add Case 3 bad-page Citation (citing page 99 of a 5-page PDF!) via Yjs
        const badCiteAttr: CitationAttributes = {
          passageId: "missing-p99",
          documentId: pdfDoc!.id,
          documentName: pdfDoc!.name,
          contentHash: pdfDoc!.contentHash,
          pageFrom: 99,
          pageTo: 99,
          location: { kind: "page", from: 99, to: 99 },
          quote:
            cfg.lang === "zh-CN"
              ? "第 99 页记录全年零延误。"
              : "Page 99 states zero annual delays.",
          check: "not-found",
          checkReason: "quote-not-on-pages",
        };
        await window.evaluate(
          async ({ id, updateBytes }) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            await bridge.applyMindUpdate(id, new Uint8Array(updateBytes));
          },
          {
            id: mindId,
            updateBytes: Array.from(
              blocksUpdate([
                mindNode("paragraph", { id: randomUUID() }, [
                  cfg.lang === "zh-CN"
                    ? "该报告第 99 页声称全年无延误"
                    : "The report claims zero annual delays on page 99",
                  mindNode("citation", { ...badCiteAttr }),
                  ".",
                ]),
              ]),
            ),
          },
        );

        // Verify bad-page Citation is marked not-found (never found/supported!)
        const badCitation = window.getByTestId("mind-editor").getByTestId("citation").first();
        await expect(badCitation).toBeVisible();
        await expect(badCitation).toHaveAttribute("data-check", "not-found");

        // Run Check and verify ground truth
        const res = await runNoteCheckAndTime(window, truth.length);
        const expected = expectedCountsOf(truth);

        // Verify every sentence's stored AND on-screen drawn mark equals the fixture truth
        const noteMarks = await readMindSentenceMarks(window, mindId);
        assertTruthSentenceBySentence(noteMarks, truth, cfg.caseId);
        await assertOnScreenNoteMarks(window, truth, cfg.caseId);
        expect(res.counts.supported ?? 0).toBe(expected.supported ?? 0);
        expect(res.counts.contradicted ?? 0).toBe(expected.contradicted ?? 0);
        expect(res.counts.unsupported ?? 0).toBeGreaterThanOrEqual(expected.unsupported ?? 0);
        expect(res.counts["own-view"] ?? 0).toBe(expected["own-view"] ?? 0);

        // Click a Contradicted mark (always visible at rest) and verify it opens the EXACT Passage it names
        const firstContradicted = truth.find((t) => t.expected === "contradicted");
        expect(firstContradicted?.sourceQuote).toBeTruthy();
        const contradictedMark = window
          .locator('[data-testid="claim-mark"][data-check="contradicted"]')
          .first();
        await pointAndClick(window, contradictedMark);
        const card = window.getByTestId("claim-card");
        await expect(card).toBeVisible();
        await expect(card).toHaveAttribute("data-check", "contradicted");
        const quoteLink = card.getByTestId("claim-open-quote").first();
        await expect(quoteLink).toBeVisible();
        await expect(card).toContainText(cfg.lang === "zh-CN" ? "港务总账" : "Maritime Ledger");
        await pointAndClick(window, quoteLink);
        // Document viewer opens beside the Note showing the exact Document, highlighted quote mark, and in view
        const viewerRegion = window.getByRole("region", { name: /Document viewer|文档查看器/ });
        await expect(viewerRegion).toBeVisible({ timeout: 15_000 });
        await expect(viewerRegion).toContainText(
          cfg.lang === "zh-CN" ? "港务总账" : "Maritime Ledger",
          { timeout: 15_000 },
        );
        const quoteHighlight = viewerRegion.locator("[data-quote-highlight]").first();
        await expect(quoteHighlight).toBeVisible({ timeout: 15_000 });
        await expect(quoteHighlight).toContainText(
          (firstContradicted?.sourceQuote ?? "").slice(0, 32),
        );
        await expect(quoteHighlight).toBeInViewport();
        const viewerBox = await viewerRegion.boundingBox();
        const quoteBox = await quoteHighlight.boundingBox();
        expect(viewerBox && quoteBox).toBeTruthy();
        expect(quoteBox!.y).toBeGreaterThanOrEqual(viewerBox!.y - 2);
        expect(quoteBox!.y + quoteBox!.height).toBeLessThanOrEqual(
          viewerBox!.y + viewerBox!.height + 2,
        );

        // Close the Document tab first so the Note is visible again even in a 900px single-pane window
        for (let i = 0; i < 3; i++) {
          const docTab = window.getByTestId("document-tab").first();
          if (!(await docTab.isVisible().catch(() => false))) break;
          await pointAndClick(window, docTab.locator("..").getByTestId("tab-close"));
        }
        await expect(window.getByTestId("document-tab")).toHaveCount(0);

        // Open the bad-page Citation (citing page 99 of a 5-page PDF) and verify the missing-page notice!
        await expect(badCitation).toBeVisible({ timeout: 10_000 });
        await pointAndClick(window, badCitation);
        const openAnyway = window.getByTestId("citation-open-anyway");
        await expect(openAnyway).toBeVisible({ timeout: 10_000 });
        await pointAndClick(window, openAnyway);
        await expect(viewerRegion.getByTestId("viewer-citation-changed")).toBeVisible({
          timeout: 15_000,
        });
        await expect(viewerRegion.getByTestId("viewer-citation-changed")).toContainText(/99/);

        // Close any open Document tabs so the Note's own Check button is focused
        for (let i = 0; i < 3; i++) {
          const docTab = window.getByTestId("document-tab").first();
          if (!(await docTab.isVisible().catch(() => false))) break;
          await pointAndClick(window, docTab.locator("..").getByTestId("tab-close"));
        }
        await expect(window.getByTestId("document-tab")).toHaveCount(0);

        // Also toggle "Show every check result" in the Check card to verify Supported marks open cleanly too
        await pointAndClick(window, noteCheck(window));
        const checkCard = window.getByTestId("check-card");
        await expect(checkCard).toBeVisible();
        const showEvery = checkCard.getByRole("switch").first();
        if (await showEvery.isVisible()) {
          await pointAndClick(window, showEvery);
          await window.keyboard.press("Escape");
          const supportedMark = window
            .locator('[data-testid="claim-mark"][data-check="supported"]')
            .first();
          await pointAndClick(window, supportedMark);
          await expect(window.getByTestId("claim-card")).toBeVisible();
          await expect(window.getByTestId("claim-card")).toHaveAttribute("data-check", "supported");
          await window.keyboard.press("Escape");
        } else {
          await window.keyboard.press("Escape");
        }

        const mem = sampleProcessTreeMemory(app.process().pid!);
        recordMetric({
          caseId: cfg.caseId,
          lang: cfg.lang,
          window: `${cfg.width}x${cfg.height}`,
          sentences: truth.length,
          ttfaMs: res.ttfaMs,
          totalMs: res.totalMs,
          counts: res.counts,
          expected,
          badPageCitationCheck: "not-found",
          memoryMb: mem.totalRssMb,
          pass: true,
        });
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }
  });

  test("Cases 5-7: Note Check scale & speed (30, 100, 200 sentences — 3x repeats for 30, RSS & ground truth)", async () => {
    const sizes: { count: number; repeats: number; caseId: string }[] = [
      { count: 30, repeats: 3, caseId: "case-5-note-30" },
      { count: 100, repeats: 3, caseId: "case-6-note-100" },
      { count: 200, repeats: 3, caseId: "case-7-note-200" },
    ];

    for (const size of sizes) {
      for (let run = 1; run <= size.repeats; run++) {
        const h = await createHarness();
        const corpusPath = join(h.sources, "Maritime Register 2025.md");
        await writeFile(corpusPath, buildReferenceCorpus("en", 220));
        const truth = buildTruthNote(size.count, "en");
        writeStressConfig(h, { mode: "normal", truth });

        const { app, window } = await launchApp(h.dataDir, {
          home: h.home,
          ownAi: join(h.bin, "claude"),
          extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
        });
        try {
          await acceptPlainTextKeys(window);
          await dismissChatSetup(window);
          await setWindowSize(app, window, 1440, 900);
          const { folderId } = await setupFolderAndAgent(window, `Scale ${size.count}`, [
            corpusPath,
          ]);
          const mindId = await writeNote(
            window,
            `Scale Note ${size.count} (run ${run})`,
            truth.map((t) => ({ text: t.text })),
            { folderId },
          );
          await openFromAllByKey(window, `mind:${mindId}`);
          await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);

          const res = await runNoteCheckAndTime(window, size.count, 240_000);
          const expected = expectedCountsOf(truth);

          assertTruthSentenceBySentence(
            await readMindSentenceMarks(window, mindId),
            truth,
            `${size.caseId}-run-${run}`,
          );
          await assertOnScreenNoteMarks(window, truth, `${size.caseId}-run-${run}`);
          expect(res.counts.supported ?? 0).toBe(expected.supported ?? 0);
          expect(res.counts.contradicted ?? 0).toBe(expected.contradicted ?? 0);
          expect(res.counts.unsupported ?? 0).toBe(expected.unsupported ?? 0);
          expect(res.counts["own-view"] ?? 0).toBe(expected["own-view"] ?? 0);

          // Measure card open responsiveness on the 200-sentence checked Note
          const cardStart = Date.now();
          await pointAndClick(
            window,
            window.locator('[data-testid="claim-mark"][data-check="contradicted"]').first(),
          );
          await expect(window.getByTestId("claim-card")).toBeVisible();
          const cardOpenMs = Date.now() - cardStart;

          const mem = sampleProcessTreeMemory(app.process().pid!);
          recordMetric({
            caseId: size.caseId,
            run,
            sentences: size.count,
            ttfaMs: res.ttfaMs,
            totalMs: res.totalMs,
            cardOpenMs,
            counts: res.counts,
            expected,
            memoryMb: mem.totalRssMb,
            processes: mem.processCount,
            pass: true,
          });
        } finally {
          await app.close();
          await cleanupHarness(h);
        }
      }
    }
  });

  test("Cases 8-9: File Checks — 50-page Word, 30-slide deck", async () => {
    // Case 8: 50-page Word report
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      const docxPath = join(h.sources, "50-Page Maritime Audit Report.docx");
      await writeFile(corpusPath, buildReferenceCorpus("en", 60));
      const { buffer, truth } = build50PageWordReport("en");
      await writeFile(docxPath, buffer);
      writeStressConfig(h, { mode: "normal", truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { docs } = await setupFolderAndAgent(window, "Word Check", [corpusPath, docxPath]);
        const target = docs.find((d) => d.kind === "docx")!;
        await openDocumentAt(window, { documentId: target.id });

        const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
        await expect(checkBtn).toBeVisible();
        const startedAt = Date.now();
        await pointAndClick(window, checkBtn);

        await expect
          .poll(() => window.getByTestId("file-check-marks").getByTestId("claim-mark").count(), {
            timeout: 180_000,
            intervals: [100, 250],
          })
          .toBeGreaterThan(0);
        const ttfaMs = Date.now() - startedAt;

        await expect(checkBtn).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 180_000,
        });
        const totalMs = Date.now() - startedAt;
        const marksCount = await window
          .getByTestId("file-check-marks")
          .getByTestId("claim-mark")
          .count();
        const mem = sampleProcessTreeMemory(app.process().pid!);

        const storedMarks = await readMindSentenceMarks(window, `file:${target.id}`);
        assertTruthSentenceBySentence(storedMarks, truth, "case-8-file-50p-docx");
        const onScreenDocxMarks = await readOnScreenFileDomMarks(window);
        assertOnScreenFileDomMarks(onScreenDocxMarks, truth, "case-8-file-50p-docx");
        expect(marksCount).toBe(storedMarks.length);
        recordMetric({
          caseId: "case-8-file-50p-docx",
          ttfaMs,
          totalMs,
          marksCount,
          memoryMb: mem.totalRssMb,
          pass: true,
        });
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }

    // Case 9: 30-slide deck
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      const pptxPath = join(h.sources, "30-Slide Operations Deck.pptx");
      await writeFile(corpusPath, buildReferenceCorpus("en", 40));
      const { buffer, truth } = build30SlideDeck();
      await writeFile(pptxPath, buffer);
      writeStressConfig(h, { mode: "normal", truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { docs } = await setupFolderAndAgent(window, "Deck Check", [corpusPath, pptxPath]);
        const target = docs.find((d) => d.kind === "pptx")!;
        await openDocumentAt(window, { documentId: target.id });

        const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
        const startedAt = Date.now();
        await pointAndClick(window, checkBtn);
        await expect(checkBtn).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 180_000,
        });
        const totalMs = Date.now() - startedAt;

        if (!(await window.getByTestId("file-check-card").isVisible())) {
          await pointAndClick(window, checkBtn);
        }
        await expect(window.getByTestId("file-check-card")).toBeVisible();
        const itemCount = await window.getByTestId("file-check-item").count();
        const mem = sampleProcessTreeMemory(app.process().pid!);

        assertTruthSentenceBySentence(
          await readMindSentenceMarks(window, `file:${target.id}`),
          truth,
          "case-9-file-30-slides",
        );
        await assertOnScreenFileListMarks(window, truth, "case-9-file-30-slides");
        expect(itemCount).toBeGreaterThan(0);
        recordMetric({
          caseId: "case-9-file-30-slides",
          totalMs,
          flaggedItems: itemCount,
          memoryMb: mem.totalRssMb,
          pass: true,
        });
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }
  });

  test("Case 10: File Check — 1,200-row workbook", async () => {
    const hostedCi = process.env.CI === "true";
    if (hostedCi) test.setTimeout(480_000);
    const checkWaitTimeoutMs = hostedCi ? 360_000 : 180_000;
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      const xlsxPath = join(h.sources, "1200-Row Maritime Workbook.xlsx");
      await writeFile(corpusPath, buildReferenceCorpus("en", 40));
      const { buffer, truth } = build1200RowWorkbook();
      await writeFile(xlsxPath, buffer);
      writeStressConfig(h, { mode: "normal", truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { docs } = await setupFolderAndAgent(window, "Workbook Check", [
          corpusPath,
          xlsxPath,
        ]);
        const target = docs.find((d) => d.kind === "xlsx")!;
        await openDocumentAt(window, { documentId: target.id });

        const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
        const startedAt = Date.now();
        await pointAndClick(window, checkBtn);
        await expect(checkBtn).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: checkWaitTimeoutMs,
        });
        const totalMs = Date.now() - startedAt;

        if (!(await window.getByTestId("file-check-card").isVisible())) {
          await pointAndClick(window, checkBtn);
        }
        await expect(window.getByTestId("file-check-card")).toBeVisible();
        await expect(window.getByTestId("file-check-formula")).toHaveCount(1);
        const mem = sampleProcessTreeMemory(app.process().pid!);
        const state10 = await checkBtn.getAttribute("data-state");
        expect(state10, `Case 10 failed! aiLog=${JSON.stringify(readAiLog(h))}`).not.toBe("failed");

        const marks = await readMindSentenceMarks(window, `file:${target.id}`);
        assertTruthSentenceBySentence(marks, truth, "case-10-file-1200-row-xlsx");
        const placements = await assertOnScreenFileListMarks(
          window,
          truth,
          "case-10-file-1200-row-xlsx",
          { notFoundApart: true },
        );
        const placedInFlagged = placements.filter((p) => p.location === "flagged").length;
        const placedInNotFound = placements.filter((p) => p.location === "not-found").length;
        console.log(
          `[case-10] card placements: flagged=${placedInFlagged}, not-found=${placedInNotFound}`,
        );

        const sentencesPerSecond =
          Math.round((marks.length / Math.max(totalMs / 1000, 0.001)) * 100) / 100;
        recordMetric({
          caseId: "case-10-file-1200-row-xlsx",
          sentences: marks.length,
          totalMs,
          sentencesPerSecond,
          memoryMb: mem.totalRssMb,
          pass: true,
        });
        if (process.env.GITHUB_STEP_SUMMARY) {
          appendFileSync(
            process.env.GITHUB_STEP_SUMMARY,
            `\n### Case 10 (1,200-row workbook)\n\n- Sentences: ${marks.length}\n- Total time: ${(totalMs / 1000).toFixed(1)}s (${sentencesPerSecond} sentences/s)\n`,
            "utf8",
          );
        }
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }
  });

  test("Case 11: File Check — PDF against 300-page PDF", async () => {
    {
      const h = await createHarness();
      const ref300Path = join(h.sources, "Maritime Compendium 300p.pdf");
      const reportPath = join(h.sources, "Audit Extract Report.pdf");
      await writeFile(ref300Path, build300PageReferencePdf());
      const { buffer, truth } = buildReportPdfFor300PageLib();
      await writeFile(reportPath, buffer);
      writeStressConfig(h, { mode: "normal", truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const indexStart = Date.now();
        const { docs } = await setupFolderAndAgent(window, "300p PDF Check", [
          ref300Path,
          reportPath,
        ]);
        const indexMs = Date.now() - indexStart;
        const target = docs.find((d) => d.name.includes("Audit Extract"))!;
        await openDocumentAt(window, { documentId: target.id });

        const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
        const startedAt = Date.now();
        await pointAndClick(window, checkBtn);
        await expect(checkBtn).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 180_000,
        });
        const totalMs = Date.now() - startedAt;
        // Open the File Check card to verify all 10 claims across the 10-page PDF were checked
        if (!(await window.getByTestId("file-check-card").isVisible())) {
          await pointAndClick(window, checkBtn);
        }
        const card = window.getByTestId("file-check-card");
        await expect(card).toBeVisible();
        const expectedPdfCounts = expectedCountsOf(truth);
        // The line at the top of every page is read, and checked, once (#5198).
        const runningLine = 1;
        const expectedLook =
          (expectedPdfCounts.contradicted ?? 0) +
          (expectedPdfCounts.unsupported ?? 0) +
          runningLine;
        await expect(checkBtn).toHaveAttribute("data-state", "look");
        await expect(checkBtn.locator(".note-check-words")).toHaveText(
          `${expectedLook} need a look`,
        );
        await expect(card.getByTestId("file-health-look")).toHaveAttribute(
          "data-count",
          String(expectedLook),
        );
        const cardText = await card.innerText();
        // Close card and step through every page of the 10-page PDF to verify every mark on screen!
        await window.keyboard.press("Escape");
        const seenPdfMarks = new Map<string, OnScreenDomMark>();
        const pageInput = window.locator("input.viewer-page-input").first();
        for (let pageNum = 1; pageNum <= truth.length; pageNum++) {
          if (pageNum > 1 && (await pageInput.isVisible().catch(() => false))) {
            await pageInput.fill(String(pageNum));
            await pageInput.press("Enter");
          }
          await expect
            .poll(async () => {
              for (const m of await readOnScreenFileDomMarks(window)) {
                seenPdfMarks.set(m.claimId, m);
              }
              const needle = truth[pageNum - 1]!.text.slice(0, 32);
              return [...seenPdfMarks.values()].some((m) => m.text.includes(needle));
            })
            .toBe(true);
        }
        const visibleMarks = seenPdfMarks.size;
        const mem = sampleProcessTreeMemory(app.process().pid!);

        const marks = await readMindSentenceMarks(window, `file:${target.id}`);
        assertTruthSentenceBySentence(marks, truth, "case-11-file-pdf-300p-lib");
        expect(
          marks.map((mark) => mark.text).filter((text) => /^Audit Extract/.test(text)),
        ).toEqual(["Audit Extract 1"]);
        assertOnScreenFileDomMarks([...seenPdfMarks.values()], truth, "case-11-file-pdf-300p-lib");
        expect(visibleMarks).toBeGreaterThanOrEqual(truth.length);
        recordMetric({
          caseId: "case-11-file-pdf-300p-lib",
          index300pMs: indexMs,
          totalMs,
          visibleMarks,
          cardSummary: cardText.slice(0, 160),
          memoryMb: mem.totalRssMb,
          pass: true,
        });
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }
  });

  test("Cases 12-14: Incremental re-check (3 edited sentences), typing during Check, two concurrent Checks", async () => {
    // Case 12: Incremental re-check after editing 3 sentences
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      await writeFile(corpusPath, buildReferenceCorpus("en", 40));
      const truth = buildTruthNote(30, "en");
      writeStressConfig(h, { mode: "normal", truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { folderId, docs } = await setupFolderAndAgent(window, "Incremental Check", [
          corpusPath,
        ]);
        const corpusDoc = docs[0]!;
        const citedIndex = 5;
        const citedTruth = truth[citedIndex]!;
        const inlineCiteAttr: CitationAttributes = {
          documentId: corpusDoc.id,
          documentName: corpusDoc.name,
          contentHash: corpusDoc.contentHash,
          passageId: null,
          pageFrom: null,
          pageTo: null,
          location: null,
          quote: citedTruth.sourceQuote ?? citedTruth.text,
          check: "found",
          checkReason: null,
        };
        const initialUpdate = Array.from(
          blocksUpdate(
            truth.map((t, i) =>
              mindNode(
                "paragraph",
                { id: randomUUID() },
                i === citedIndex ? [t.text, mindNode("citation", { ...inlineCiteAttr })] : [t.text],
              ),
            ),
          ),
        );
        const mindId = await window.evaluate(
          async ({ title, update, folder }) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const mind = await bridge.createMind({ title, folderId: folder });
            await bridge.applyMindUpdate(mind.id, new Uint8Array(update));
            await bridge.closeMind(mind.id);
            return mind.id;
          },
          { title: "Incremental 30", update: initialUpdate, folder: folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);
        await runNoteCheckAndTime(window, 30);
        const marksBefore = await readMindSentenceMarks(window, mindId);
        assertTruthSentenceBySentence(marksBefore, truth, "case-12-before-edit");

        const logBefore = readAiLog(h).length;
        // Edit 3 specific sentences in the editor (indices 0, 1, 3 — all originally supported)
        const editedTexts = [
          "Entry F001 shows Alderwick Berth 1 handled 9999 vessels and generated $17 million in 2025.", // flipped to contradicted
          "Entry F002 shows Bramley Berth 1 closed permanently due to volcanic eruption in 2025.", // flipped to not-found
          "Entry F004 shows Dunmore Berth 1 handled 544 vessels and generated $23 million in 2025 (confirmed).", // still supported
        ];
        const editor = window.getByTestId("mind-editor");
        const targetParagraphIndices = [0, 1, 3];
        for (let idx = 0; idx < targetParagraphIndices.length; idx++) {
          const p = editor.locator(":scope > p").nth(targetParagraphIndices[idx]!);
          await p.click({ clickCount: 3 });
          await window.keyboard.press("Backspace");
          await window.keyboard.type(editedTexts[idx]!);
        }

        // Update truth rules for the 3 edited sentences
        const updatedTruth: TruthSentence[] = [
          ...truth,
          {
            index: 100,
            text: editedTexts[0]!,
            expected: "contradicted",
            sourceQuote: truth[0]!.sourceQuote,
            wrongFragment: "9999 vessels",
            rightFragment: "511 vessels",
          },
          {
            index: 101,
            text: editedTexts[1]!,
            expected: "not-found",
          },
          {
            index: 102,
            text: editedTexts[2]!,
            expected: "supported",
            sourceQuote: truth[3]!.sourceQuote,
          },
        ];
        writeStressConfig(h, { mode: "normal", truth: updatedTruth });

        // Press Check again (via Check card or Check button)
        const button = noteCheck(window);
        const stateBeforeRecheck = await button.getAttribute("data-state");
        const recheckStart = Date.now();
        if (stateBeforeRecheck === "check") {
          await pointAndClick(window, button);
        } else {
          await pointAndClick(window, button);
          const checkCard = window.getByTestId("check-card");
          await expect(checkCard).toBeVisible();
          const recheckBtn = checkCard.getByRole("button", { name: /Check/i }).first();
          await pointAndClick(window, recheckBtn);
        }

        await expect
          .poll(
            async () => {
              const state = await button.getAttribute("data-state");
              const newLogs = readAiLog(h).slice(logBefore);
              const reported = newLogs.filter((e) => e.event === "report_check").length;
              return state !== "checking" && reported > 0;
            },
            { timeout: 60_000 },
          )
          .toBe(true);
        const recheckMs = Date.now() - recheckStart;

        const newEvents = readAiLog(h).slice(logBefore);
        const recheckedCount = newEvents
          .filter((e) => e.event === "report_check")
          .reduce((sum, e) => sum + Number(e.reported ?? 0), 0);

        expect(recheckedCount).toBe(3);
        const marksAfter = await readMindSentenceMarks(window, mindId);
        // The 3 edited sentences must hold their exact new verdicts (stored and on screen).
        assertTruthSentenceBySentence(
          marksAfter,
          updatedTruth.slice(truth.length),
          "case-12-edited-3",
        );
        await assertOnScreenNoteMarks(
          window,
          [
            ...truth.filter((_, i) => !targetParagraphIndices.includes(i)),
            ...updatedTruth.slice(truth.length),
          ],
          "case-12-after-edit-on-screen",
        );
        // Every one of the 27 unedited sentences must keep its exact markId, state, says, evidence, unsupported, change, checkedAt, and inline citations untouched.
        const editedSet = new Set(targetParagraphIndices);
        const untouchedTruth = truth.filter((_, i) => !editedSet.has(i));
        expect(untouchedTruth).toHaveLength(27);
        const untouchedBefore = untouchedTruth.map((orig) => {
          const before = marksBefore.find((m) => m.text.includes(orig.text.slice(0, 48)));
          expect(before, `missing before mark for "${orig.text.slice(0, 50)}"`).toBeDefined();
          return before!;
        });
        expect(
          untouchedBefore.some((m) => Boolean(m.says)),
          "untouched marks must carry non-empty says explanations",
        ).toBe(true);
        expect(
          untouchedBefore.some((m) => m.evidence !== null),
          "untouched marks must carry non-empty evidence",
        ).toBe(true);
        expect(
          untouchedBefore.some((m) => Boolean(m.unsupported?.reason)),
          "untouched marks must carry non-empty unsupported.reason",
        ).toBe(true);
        expect(
          untouchedBefore.some((m) => m.inlineCitations.length > 0),
          "untouched marks must carry at least one inline Citation",
        ).toBe(true);
        for (let i = 0; i < untouchedTruth.length; i++) {
          const orig = untouchedTruth[i]!;
          const before = untouchedBefore[i]!;
          const after = marksAfter.find((m) => m.text.includes(orig.text.slice(0, 48)));
          expect(after, `missing after mark for "${orig.text.slice(0, 50)}"`).toBeDefined();
          expect(after).toEqual(before);
        }
        const countsAfter = await readMarkCounts(window);
        recordMetric({
          caseId: "case-12-incremental-recheck-3",
          recheckMs,
          recheckedCount,
          countsAfter,
          pass: recheckedCount === 3,
        });
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }

    // Case 13: Typing while Check is running
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      await writeFile(corpusPath, buildReferenceCorpus("en", 40));
      const truth = buildTruthNote(30, "en");
      writeFileSync(h.holdPath, "hold");
      writeStressConfig(h, { mode: "slow-batch", holdFile: h.holdPath, truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { folderId } = await setupFolderAndAgent(window, "Typing During Check", [corpusPath]);
        const mindId = await writeNote(
          window,
          "Live Typing Note",
          truth.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);
        const button = noteCheck(window);
        await pointAndClick(window, button);

        // Wait until first batch lands and AI is holding
        await expect
          .poll(() => readAiLog(h).some((e) => e.event === "holding"), { timeout: 60_000 })
          .toBe(true);

        // Type new text into the Note while Check is active
        const typedLine = "Added live sentence while Check is running: 1234567890.";
        const editor = window.getByTestId("mind-editor");
        const lastP = editor.locator(":scope > p").last();
        await lastP.click();
        await window.keyboard.press("End");
        await window.keyboard.press("Enter");
        await window.keyboard.type(typedLine, { delay: 10 });
        await expect(editor).toContainText(typedLine);

        // Release hold and let Check finish
        unlinkSync(h.holdPath);
        await expect(button).not.toHaveAttribute("data-state", "checking", { timeout: 60_000 });

        // Verify typed text was NOT lost and was NOT falsely marked Supported!
        await expect(editor).toContainText(typedLine);
        const newParaState = await window.evaluate((needle) => {
          const paras = Array.from(document.querySelectorAll('[data-testid="mind-editor"] > p'));
          const hit = paras.find((p) => p.textContent?.includes(needle));
          if (!hit) return "missing";
          // Find any claim-mark inside or associated with this paragraph
          return hit.getAttribute("data-check") ?? "unmarked";
        }, typedLine);
        expect(newParaState).not.toBe("missing");
        expect(newParaState).not.toBe("supported");

        recordMetric({
          caseId: "case-13-typing-during-check",
          typedTextIntact: true,
          newParaState,
          pass: true,
        });
      } finally {
        if (existsSync(h.holdPath)) unlinkSync(h.holdPath);
        await app.close();
        await cleanupHarness(h);
      }
    }

    // Case 14: Two Checks running concurrently in two Notes
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      await writeFile(corpusPath, buildReferenceCorpus("en", 60));
      const truthA = buildTruthNote(20, "en");
      const truthB = buildTruthNote(25, "en").slice(5); // 20 different sentences
      writeStressConfig(h, {
        mode: "normal",
        batchDelayMs: 300,
        truth: [...truthA, ...truthB],
      });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { folderId } = await setupFolderAndAgent(window, "Concurrent Checks", [corpusPath]);
        const mindA = await writeNote(
          window,
          "Concurrent Note A",
          truthA.map((t) => ({ text: t.text })),
          { folderId },
        );
        const mindB = await writeNote(
          window,
          "Concurrent Note B",
          truthB.map((t) => ({ text: t.text })),
          { folderId },
        );

        await openFromAllByKey(window, `mind:${mindA}`);
        await pointAndClick(window, noteCheck(window));
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", {
          timeout: 30_000,
        });
        await openFromAllByKey(window, `mind:${mindB}`);
        await pointAndClick(window, noteCheck(window));
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", {
          timeout: 30_000,
        });

        // Wait for Note B to finish
        await expect(noteCheck(window)).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 120_000,
        });
        const countsB = await readMarkCounts(window);

        // Switch back to Note A and confirm it also finished cleanly with exact ground truth
        await openFromAllByKey(window, `mind:${mindA}`);
        await expect(noteCheck(window)).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 120_000,
        });
        const countsA = await readMarkCounts(window);

        const expA = expectedCountsOf(truthA);
        const expB = expectedCountsOf(truthB);
        expect(countsA.supported ?? 0).toBe(expA.supported ?? 0);
        expect(countsA.contradicted ?? 0).toBe(expA.contradicted ?? 0);
        expect(countsB.supported ?? 0).toBe(expB.supported ?? 0);
        expect(countsB.contradicted ?? 0).toBe(expB.contradicted ?? 0);

        recordMetric({
          caseId: "case-14-two-concurrent-checks",
          countsA,
          countsB,
          pass: true,
        });
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }
  });

  test("Cases 15-17: Stop mid-Check, force-quit mid-Check & reopen, AI program fails halfway & signed out", async () => {
    // Case 15: Stop mid-Check on 100-sentence Note
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      await writeFile(corpusPath, buildReferenceCorpus("en", 110));
      const truth = buildTruthNote(100, "en");
      writeFileSync(h.holdPath, "hold");
      writeStressConfig(h, { mode: "slow-batch", holdFile: h.holdPath, truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { folderId } = await setupFolderAndAgent(window, "Stop Mid-Check", [corpusPath]);
        const mindId = await writeNote(
          window,
          "Stoppable 100",
          truth.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);
        const button = noteCheck(window);
        await pointAndClick(window, button);

        await expect
          .poll(() => readAiLog(h).some((e) => e.event === "holding"), { timeout: 60_000 })
          .toBe(true);

        const landedBeforeStop = await window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"]:not([data-check="checking"])')
              .length,
        );
        expect(landedBeforeStop).toBeGreaterThan(0);

        const stopBtn = window.getByTestId("note-check-stop");
        await expect(stopBtn).toBeVisible();
        await pointAndClick(window, stopBtn);

        await expect(button).not.toHaveAttribute("data-state", "checking", { timeout: 30_000 });
        const stuckChecking = await window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"][data-check="checking"]').length,
        );
        expect(stuckChecking).toBe(0);
        const landedAfterStop = await window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"]:not([data-check="checking"])')
              .length,
        );
        expect(landedAfterStop).toBeGreaterThanOrEqual(landedBeforeStop);
        // Verify Stop left ZERO sentences marked as checked that were never reported.
        const reportedOnStop = new Set(
          readAiLog(h)
            .filter((e) => e.event === "report_check")
            .flatMap((e) => (Array.isArray(e.reportedTexts) ? (e.reportedTexts as string[]) : [])),
        );
        const marksOnStop = await readMindSentenceMarks(window, mindId);
        expect(marksOnStop.length).toBeGreaterThan(0);
        expect(marksOnStop.length).toBeLessThan(truth.length);
        for (const m of marksOnStop) {
          expect(m.state).not.toBe("checking");
          const wasReported = [...reportedOnStop].some(
            (r) => r.includes(m.text.slice(0, 40)) || m.text.includes(r.slice(0, 40)),
          );
          expect(
            wasReported,
            `Unreported sentence was marked checked after Stop: "${m.text}"`,
          ).toBe(true);
          const expected = truth.find((t) => m.text.includes(t.text.slice(0, 40)));
          expect(expected).toBeDefined();
          if (expected) expect(m.state).toBe(expectedStateOf(expected.expected));
        }

        recordMetric({
          caseId: "case-15-stop-mid-check",
          landedBeforeStop,
          landedAfterStop,
          stuckChecking,
          pass: true,
        });
      } finally {
        if (existsSync(h.holdPath)) unlinkSync(h.holdPath);
        await app.close();
        await cleanupHarness(h);
      }
    }

    // Case 16: Force-quit (SIGKILL) mid-Check and reopen
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      await writeFile(corpusPath, buildReferenceCorpus("en", 60));
      const truth = buildTruthNote(40, "en");
      writeFileSync(h.holdPath, "hold");
      writeStressConfig(h, { mode: "slow-batch", holdFile: h.holdPath, truth });

      let mindId = "";
      let landedBeforeKill = 0;
      const first = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(first.window);
        await dismissChatSetup(first.window);
        await setWindowSize(first.app, first.window, 1440, 900);
        const { folderId } = await setupFolderAndAgent(first.window, "Kill Mid-Check", [
          corpusPath,
        ]);
        mindId = await writeNote(
          first.window,
          "Kill Mid-Check Note",
          truth.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(first.window, `mind:${mindId}`);
        await pointAndClick(first.window, noteCheck(first.window));

        await expect
          .poll(() => readAiLog(h).some((e) => e.event === "holding"), { timeout: 60_000 })
          .toBe(true);
        landedBeforeKill = await first.window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"]:not([data-check="checking"])')
              .length,
        );
        expect(landedBeforeKill).toBeGreaterThan(0);
        // Simulate abrupt quit / crash by killing the Electron process directly by PID
        const pid = first.app.process().pid!;
        process.kill(pid, "SIGKILL");
        await first.app.close().catch(() => {});
      } catch {
        // expected on SIGKILL
      } finally {
        if (existsSync(h.holdPath)) unlinkSync(h.holdPath);
      }

      // Relaunch on the exact same dataDir with normal mode
      writeStressConfig(h, { mode: "normal", truth });
      const second = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await setWindowSize(second.app, second.window, 1440, 900);
        await openFromAllByKey(second.window, `mind:${mindId}`);
        await expect(frontMind(second.window)).toHaveAttribute("data-mind-id", mindId);
        // Must NOT be stuck in "checking" state after relaunch
        await expect(noteCheck(second.window)).not.toHaveAttribute("data-state", "checking");
        const stuckAfterReopen = await second.window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"][data-check="checking"]').length,
        );
        const landedAfterReopen = await second.window.evaluate(
          () =>
            document.querySelectorAll('[data-testid="claim-mark"]:not([data-check="checking"])')
              .length,
        );
        expect(stuckAfterReopen).toBe(0);
        expect(landedAfterReopen).toBeGreaterThanOrEqual(landedBeforeKill);
        // Verify SIGKILL + reopen left ZERO sentences marked as checked that were never reported.
        const reportedBeforeKill = new Set(
          readAiLog(h)
            .filter((e) => e.event === "report_check")
            .flatMap((e) => (Array.isArray(e.reportedTexts) ? (e.reportedTexts as string[]) : [])),
        );
        const marksAfterReopen = await readMindSentenceMarks(second.window, mindId);
        expect(marksAfterReopen.length).toBeGreaterThan(0);
        expect(marksAfterReopen.length).toBeLessThan(truth.length);
        for (const m of marksAfterReopen) {
          expect(m.state).not.toBe("checking");
          const wasReported = [...reportedBeforeKill].some(
            (r) => r.includes(m.text.slice(0, 40)) || m.text.includes(r.slice(0, 40)),
          );
          expect(
            wasReported,
            `Unreported sentence was marked checked after SIGKILL+reopen: "${m.text}"`,
          ).toBe(true);
          const expected = truth.find((t) => m.text.includes(t.text.slice(0, 40)));
          expect(expected).toBeDefined();
          if (expected) expect(m.state).toBe(expectedStateOf(expected.expected));
        }

        recordMetric({
          caseId: "case-16-quit-mid-check-reopen",
          landedBeforeKill,
          landedAfterReopen,
          stuckAfterReopen,
          pass: true,
        });
      } finally {
        await second.app.close();
        await cleanupHarness(h);
      }
    }

    // Case 17: AI program fails halfway + signed out
    {
      const h = await createHarness();
      const corpusPath = join(h.sources, "Maritime Register 2025.md");
      await writeFile(corpusPath, buildReferenceCorpus("en", 60));
      const truth = buildTruthNote(40, "en");
      writeStressConfig(h, { mode: "fail-halfway", truth });

      const { app, window } = await launchApp(h.dataDir, {
        home: h.home,
        ownAi: join(h.bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: h.configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const { folderId } = await setupFolderAndAgent(window, "Fail Halfway", [corpusPath]);
        const mindId = await writeNote(
          window,
          "Fail Halfway Note",
          truth.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);

        const button = noteCheck(window);
        await pointAndClick(window, button);
        await expect(button).not.toHaveAttribute("data-state", "checking", { timeout: 60_000 });

        // Open card to confirm error message is shown plainly
        if (!(await window.getByTestId("check-card").isVisible())) {
          await pointAndClick(window, button);
        }
        const cardText = await window.getByTestId("check-card").innerText();
        const partialMarks = await readMarkCounts(window);
        const stuckChecking = partialMarks.checking ?? 0;
        expect(stuckChecking).toBe(0);

        // Retry with normal mode and confirm it finishes cleanly
        writeStressConfig(h, { mode: "normal", truth });
        const retryBtn = window
          .getByTestId("check-card")
          .locator('[data-testid="checks-asked-line-ask"], [data-testid="check-card-again"]')
          .first();
        if (await retryBtn.isVisible().catch(() => false)) {
          await pointAndClick(window, retryBtn);
        } else {
          await window.keyboard.press("Escape");
          await pointAndClick(window, button);
        }
        const expected = expectedCountsOf(truth);
        await expect
          .poll(async () => (await readMarkCounts(window)).supported ?? 0, {
            timeout: 120_000,
            intervals: [250, 500],
          })
          .toBe(expected.supported ?? 0);
        await expect(button).not.toHaveAttribute("data-state", "checking", { timeout: 60_000 });
        const finalCounts = await readMarkCounts(window);
        expect(finalCounts.supported ?? 0).toBe(expected.supported ?? 0);
        expect(finalCounts.contradicted ?? 0).toBe(expected.contradicted ?? 0);

        // Now test signed-out state on a fresh Note
        writeStressConfig(h, { mode: "signed-out", truth });
        const signedOutMind = await writeNote(
          window,
          "Signed Out Note",
          truth.slice(0, 3).map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${signedOutMind}`);
        await pointAndClick(window, noteCheck(window));
        await expect(window.getByTestId("checks-asked")).toContainText("signed in", {
          timeout: 30_000,
        });
        const signedOutText = await window.getByTestId("checks-asked").innerText();

        recordMetric({
          caseId: "case-17-ai-fail-halfway-and-signed-out",
          partialMarks,
          stuckChecking,
          halfwayCardText: cardText.slice(0, 200),
          signedOutCardText: signedOutText.slice(0, 200),
          finalCounts,
          pass: true,
        });
      } finally {
        await app.close();
        await cleanupHarness(h);
      }
    }
  });
});
