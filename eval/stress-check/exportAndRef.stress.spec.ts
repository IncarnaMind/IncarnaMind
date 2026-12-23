import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { chmod, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { openDocumentFromAll, openFromAllByKey } from "../../e2e/all";
import {
  acceptPlainTextKeys,
  addDocuments,
  blocksUpdate,
  claudeCodeInHome,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  exportFromMenu,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  mindNode,
  nameMind,
  newMind,
  noteCheck,
  openExportOptions,
  openSavedPage,
  openShareSheet,
  pointAndClick,
  removeDataFolder,
  requestsMade,
  savedPath,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  writeNote,
} from "../../e2e/app";
import type { CitationAttributes, CoreBridge } from "../../src/core/api";
import { part, unzip } from "../../tests/helpers/docx";
import {
  type ReferenceServices,
  startReferenceServices,
} from "../../tests/helpers/referenceServices";
import {
  build80ReferencePaper,
  buildReferenceCorpus,
  buildRoundTripDocx,
  buildTruthNote,
  sampleProcessTreeMemory,
  validateDocxPackage,
} from "./fixtures";
import {
  extractDocxCommentsBySentence,
  extractDocxMediaBuffers,
  extractDocxStructure,
  readMindSentenceMarks,
} from "./truthCheck";

const RESULTS_DIR = resolve(__dirname, "..", "results");
mkdirSync(RESULTS_DIR, { recursive: true });
const METRICS_FILE = join(RESULTS_DIR, "stress-check-metrics.jsonl");
const STRESS_OWN_AI = resolve(__dirname, "stressOwnAi.mjs");

function recordMetric(entry: Record<string, unknown>) {
  appendFileSync(METRICS_FILE, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

test.describe("Check stress suite: Reference Check, Export, Word Round-Trip & Share Page (Cases 18-21)", () => {
  test("Case 18: Reference check on an 80-reference paper (EN & zh-CN, 1440 & 900, ground truth, local mode)", async () => {
    const dataDir = await createDataFolder();
    const sources = await realpath(await createDataFolder());
    const home = await realpath(await createDataFolder());
    const bin = await realpath(await createDataFolder());
    const configPath = join(bin, "stress-config.json");
    const paper = build80ReferencePaper();
    const services: ReferenceServices = await startReferenceServices({
      works: paper.crossrefWorks,
      openalex: paper.openAlexWorks,
    });

    try {
      await writeFile(
        join(bin, "claude"),
        `#!/bin/sh\nexec "${process.execPath}" "${STRESS_OWN_AI}" "$@"\n`,
      );
      await chmod(join(bin, "claude"), 0o755);
      await claudeCodeInHome(home);
      const holdPath = join(bin, "hold-ref-check");
      const logPath = join(bin, "ref-ai.jsonl");
      writeFileSync(holdPath, "hold");
      await writeFile(
        configPath,
        JSON.stringify({
          mode: "normal",
          referenceLines: paper.referenceLines,
          holdBeforeReport: true,
          holdFile: holdPath,
          logFile: logPath,
          truth: [
            {
              match: "Alderwick Berth 1 handled 511 vessels",
              verdict: "supported",
              sourceQuote:
                "In 2025 Alderwick Berth 1 handled 511 vessels and generated $17 million in revenue.",
            },
          ],
        }),
      );

      const pdfPath = join(sources, "Coastal Sediment 80 Refs.pdf");
      const notesPath = join(sources, "Notes.md");
      await writeFile(pdfPath, paper.pdf);
      await writeFile(
        notesPath,
        "# Notes\n\nIn 2025 Alderwick Berth 1 handled 511 vessels and generated $17 million in revenue.\n",
      );

      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: join(bin, "claude"),
        referenceLookup: services.url,
        extraEnv: { INCARNAMIND_STRESS_CONFIG: configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await setWindowSize(app, window, 1440, 900);
        await dismissChatSetup(window);
        await window.evaluate(
          async (files) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const folder = await bridge.createLibraryGroup({
              name: "Paper Check",
              description: "",
            });
            await bridge.addDocuments(files, { groupId: folder.id });
            await bridge.setAgentsEnabled(true);
            await bridge.connectAgent({
              name: "Claude Code",
              client: "claude-code",
              folderIds: [folder.id],
            });
          },
          [pdfPath, notesPath],
        );
        await expectReadyDocuments(window, 2);
        await openDocumentFromAll(window, "Coastal Sediment 80 Refs");

        // Zero HTTP requests to Crossref/OpenAlex before Check or Check references is pressed
        expect(services.requests).toHaveLength(0);

        const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
        await pointAndClick(window, checkBtn);

        // Wait until the own-AI claim check is actively holding mid-run
        await expect
          .poll(
            () =>
              existsSync(logPath) &&
              readFileSync(logPath, "utf8").includes("holding-before-report"),
            { timeout: 60_000 },
          )
          .toBe(true);
        await expect(checkBtn).toHaveAttribute("data-state", "checking");

        // The model hasn't yet said which paragraphs are entries (#4382).
        const card = window.getByTestId("file-check-card");
        if (!(await card.isVisible())) {
          await pointAndClick(window, checkBtn);
        }
        await expect(card).toBeVisible();
        const line = window.getByTestId("references-line");
        await expect(line).toHaveCount(0);
        expect(services.requests).toHaveLength(0);

        // Release claim check hold and let it finish; still zero lookup requests before pressing Check references
        unlinkSync(holdPath);
        await expect(checkBtn).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 120_000,
        });
        expect(services.requests).toHaveLength(0);

        if (!(await card.isVisible())) {
          await pointAndClick(window, checkBtn);
        }
        await expect(card.getByTestId("file-check-references-left-out")).toContainText(
          "80 reference entries",
        );
        await expect(line).toBeVisible();
        await expect(line.getByTestId("references-sends")).toContainText("80 references");

        await window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.setLocalOnly(true);
        });
        const local = card.getByTestId("references-local-mode");
        await expect(local).toBeVisible();
        await expect(line).toHaveCount(0);
        await pointAndClick(window, local.getByTestId("references-local-mode-off"));
        await expect(line.getByTestId("references-sends")).toContainText("80 references");
        expect(services.requests).toHaveLength(0);

        const startMs = Date.now();
        await pointAndClick(window, line.getByTestId("references-check"));
        await expect(line.getByTestId("references-done")).toBeVisible({ timeout: 120_000 });
        const lookupMs = Date.now() - startMs;
        expect(services.requests.length).toBeGreaterThan(0);

        // Summary and rows agree: not-listed entries say "not in Crossref or OpenAlex" (never "not found")
        const summaryText = await line.getByTestId("references-done").innerText();
        expect(summaryText).toContain("80 references");
        expect(summaryText).toContain("15 not in Crossref or OpenAlex");
        expect(summaryText).toContain("5 don’t match");
        expect(summaryText).not.toContain("not found");

        // Ruling 5: initially shows 20 issue rows (15 not-found + 5 mismatch) + folded "60 found"
        const listed = window.getByTestId("reference-check");
        await expect(listed).toHaveCount(20);
        const foundToggle = window.getByTestId("references-found-toggle");
        await expect(foundToggle).toContainText("60 found");
        await pointAndClick(window, foundToggle);
        await expect(listed).toHaveCount(80);

        // Assert sticky summary stays pinned at the top of the card while scrolling through all 80 rows
        const stickyCheck = await window.evaluate(() => {
          const card = document.querySelector<HTMLElement>('[data-testid="file-check-card"]');
          const refLine = document.querySelector<HTMLElement>('[data-testid="references-line"]');
          const firstRow = document.querySelector<HTMLElement>('[data-testid="reference-check"]');
          if (!card || !refLine || !firstRow) return null;
          const scroller =
            card.querySelector<HTMLElement>(".check-card-body") ??
            (card.scrollHeight > card.clientHeight ? card : refLine.parentElement);
          if (!scroller) return null;
          const pos = getComputedStyle(refLine).position;
          const beforeRowTop = firstRow.getBoundingClientRect().top;
          scroller.scrollTop = Math.max(400, scroller.scrollHeight / 2);
          const afterLineTop = refLine.getBoundingClientRect().top;
          const afterRowTop = firstRow.getBoundingClientRect().top;
          const scrollerTop = scroller.getBoundingClientRect().top;
          scroller.scrollTop = 0;
          return { pos, beforeRowTop, afterRowTop, afterLineTop, scrollerTop };
        });
        expect(stickyCheck).not.toBeNull();
        expect(stickyCheck!.pos).toBe("sticky");
        expect(stickyCheck!.afterRowTop).toBeLessThan(stickyCheck!.beforeRowTop - 50);
        expect(stickyCheck!.afterLineTop).toBeGreaterThanOrEqual(stickyCheck!.scrollerTop - 10);
        expect(stickyCheck!.afterLineTop).toBeLessThanOrEqual(stickyCheck!.scrollerTop + 40);

        const markDistribution = await window.evaluate(() => {
          const counts: Record<string, number> = {};
          const rows: { text: string; mark: string }[] = [];
          let inventedShownFound = 0;
          for (const el of document.querySelectorAll('[data-testid="reference-check"]')) {
            const mark = el.getAttribute("data-mark") ?? "unknown";
            const text = el.textContent ?? "";
            rows.push({ text, mark });
            counts[mark] = (counts[mark] ?? 0) + 1;
            if (mark === "found" && text.includes("Phantasmic ")) {
              inventedShownFound += 1;
            }
          }
          return { counts, inventedShownFound, rows };
        });

        // CRITICAL TRUTH ASSERTION: per-entry verification for ALL 80 references!
        expect(markDistribution.inventedShownFound).toBe(0);
        expect(markDistribution.counts["not-listed"] ?? 0).toBe(paper.expectedCounts.invented);
        expect(markDistribution.counts.mismatch ?? 0).toBe(paper.expectedCounts.mismatch);
        expect(
          markDistribution.counts.found ?? 0,
          `distribution=${JSON.stringify(markDistribution.counts)}`,
        ).toBe(paper.expectedCounts.foundCrossref + paper.expectedCounts.foundOpenAlex);
        const refMismatches: string[] = [];
        for (const entry of paper.expectedEntries) {
          const row = markDistribution.rows.find((r) => r.text.includes(entry.needle));
          if (!row) {
            refMismatches.push(`MISSING ref #${entry.index} (${entry.needle})`);
          } else if (row.mark !== entry.expectedMark) {
            refMismatches.push(
              `WRONG ref #${entry.index} (${entry.needle}): expected=${entry.expectedMark} actual=${row.mark}`,
            );
          }
        }
        expect(
          refMismatches,
          `Per-entry reference mismatches:\n${refMismatches.join("\n")}`,
        ).toEqual([]);

        // Verify Chinese + narrow 900px layout + aligned "在 Crossref 和 OpenAlex 中都没有" wording
        await setLanguage(window, "zh-CN");
        await setWindowSize(app, window, 900, 700);
        const zhSummary = await line.getByTestId("references-done").innerText();
        expect(zhSummary).toContain("80");
        expect(zhSummary).toContain("15 条在 Crossref 和 OpenAlex 中都没有");
        expect(zhSummary).not.toContain("未找到");

        // Keyboard jump to first flagged reference
        await listed.first().focus();
        await window.keyboard.press("Enter");
        await expect(window.getByTestId("file-check-card")).toBeHidden();

        const mem = sampleProcessTreeMemory(app.process().pid!);
        recordMetric({
          caseId: "case-18-reference-check-80",
          lookupMs,
          counts: markDistribution.counts,
          inventedShownFound: markDistribution.inventedShownFound,
          expected: paper.expectedCounts,
          memoryMb: mem.totalRssMb,
          pass: true,
        });
      } finally {
        await app.close();
      }
    } finally {
      await services.close();
      await removeDataFolder(dataDir);
      await removeDataFolder(sources);
      await removeDataFolder(home);
      await removeDataFolder(bin);
    }
  });

  test("Case 19: Export with Check Marks — Word comments, PDF unmarked warning, option off (100-sentence Note, EN & zh-CN)", async () => {
    const dataDir = await createDataFolder();
    const sources = await realpath(await createDataFolder());
    const home = await realpath(await createDataFolder());
    const out = await realpath(await createDataFolder());
    const bin = await realpath(await createDataFolder());
    const configPath = join(bin, "stress-config.json");

    try {
      await writeFile(
        join(bin, "claude"),
        `#!/bin/sh\nexec "${process.execPath}" "${STRESS_OWN_AI}" "$@"\n`,
      );
      await chmod(join(bin, "claude"), 0o755);
      await claudeCodeInHome(home);

      const corpusPath = join(sources, "Maritime Register 2025.md");
      await writeFile(corpusPath, buildReferenceCorpus("en", 110));
      const truth = buildTruthNote(100, "en");
      await writeFile(
        configPath,
        JSON.stringify({
          mode: "normal",
          truth: truth.map((t) => ({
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

      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: join(bin, "claude"),
        extraEnv: { INCARNAMIND_STRESS_CONFIG: configPath },
      });
      try {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        const folderId = await window.evaluate(async (file) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const folder = await bridge.createLibraryGroup({
            name: "Export Stress",
            description: "",
          });
          await bridge.addDocuments([file], { groupId: folder.id });
          await bridge.setAgentsEnabled(true);
          await bridge.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [folder.id],
          });
          return folder.id;
        }, corpusPath);
        await expectReadyDocuments(window, 1);

        const mindId = await writeNote(
          window,
          "Checked 100 Export",
          truth.map((t) => ({ text: t.text })),
          { folderId },
        );
        await openFromAllByKey(window, `mind:${mindId}`);
        await pointAndClick(window, noteCheck(window));
        await expect(noteCheck(window)).not.toHaveAttribute("data-state", /check|checking/, {
          timeout: 180_000,
        });

        await setOutputLocation(window, out);
        const result = window.getByTestId("export-result");

        // 1. Export Word with Check comments ON
        const docxStart = Date.now();
        await exportFromMenu(window, "docx");
        await expect(result.getByTestId("export-comments")).toBeVisible();
        const docxMs = Date.now() - docxStart;
        const docxCommentLabel = await result.getByTestId("export-comments").innerText();
        const exportedDocxPath = await savedPath(window, "Checked 100 Export.docx");
        const exportedDocxBuf = await readFile(exportedDocxPath);
        const validation = validateDocxPackage(exportedDocxBuf);
        expect(validation.valid, `Exported .docx errors: ${validation.errors.join("; ")}`).toBe(
          true,
        );
        const commentsXml = part(unzip(exportedDocxBuf), "word/comments.xml");
        expect(commentsXml).toContain("Contradicted:");
        // Verify 1-for-1: exported Word comments carry the EXACT same marks on the EXACT same sentences as the screen!
        const screenMarks = await readMindSentenceMarks(window, mindId);
        const screenFlagged = screenMarks.filter(
          (m) => m.state === "contradicted" || m.state === "unsupported",
        );
        expect(
          screenFlagged.some((m) => m.state === "contradicted" && Boolean(m.says)),
          "expected contradicted screen marks with non-empty says explanations",
        ).toBe(true);
        const docxComments = extractDocxCommentsBySentence(exportedDocxBuf);
        expect(docxComments).toHaveLength(screenFlagged.length);
        const commentMismatches: string[] = [];
        for (const flagged of screenFlagged) {
          const needle = flagged.text.slice(0, 44);
          const matched = docxComments.find(
            (c) => c.anchoredText.includes(needle) || needle.includes(c.anchoredText),
          );
          if (!matched) {
            commentMismatches.push(`MISSING Word comment for ${flagged.state}: "${needle}"`);
            continue;
          }
          if (flagged.state === "contradicted") {
            expect(
              flagged.says,
              `expected non-empty says explanation for contradicted "${needle}"`,
            ).toBeTruthy();
            if (!matched.commentText.includes("Contradicted:")) {
              commentMismatches.push(
                `WRONG comment label for contradicted "${needle}": "${matched.commentText.slice(0, 60)}"`,
              );
            }
            if (flagged.says && !matched.commentText.includes(flagged.says.slice(0, 40))) {
              commentMismatches.push(
                `WRONG comment body for "${needle}": expected says "${flagged.says.slice(0, 40)}" inside "${matched.commentText.slice(0, 80)}"`,
              );
            }
          } else {
            if (matched.commentText.includes("Contradicted:")) {
              commentMismatches.push(
                `WRONG comment label for unsupported "${needle}": "${matched.commentText.slice(0, 60)}"`,
              );
            }
            if (flagged.unsupported?.word === "not-found") {
              if (!matched.commentText.includes("Not found in the Documents checked.")) {
                commentMismatches.push(
                  `WRONG comment label for not-found "${needle}": "${matched.commentText.slice(0, 60)}"`,
                );
              }
            } else {
              const expectedReason = flagged.unsupported?.reason ?? "";
              expect(
                expectedReason,
                `expected non-empty unsupported.reason for "${needle}"`,
              ).not.toBe("");
              if (!matched.commentText.includes(expectedReason.slice(0, 40))) {
                commentMismatches.push(
                  `WRONG comment body for "${needle}": expected reason "${expectedReason.slice(0, 40)}" inside "${matched.commentText.slice(0, 80)}"`,
                );
              }
            }
          }
        }
        expect(
          commentMismatches,
          `Exported Word comment mismatches:\n${commentMismatches.slice(0, 10).join("\n")}`,
        ).toEqual([]);

        // Verify Chinese export-comments wording
        await setLanguage(window, "zh-CN");
        await expect(result.getByTestId("export-comments")).toContainText("核对批注");
        await setLanguage(window, "en");

        // 2. Export PDF -> verify saved PDF exists and unmarked warning + Export as Word instead
        const pdfStart = Date.now();
        await exportFromMenu(window, "pdf");
        const unmarked = result.getByTestId("export-unmarked");
        await expect(unmarked).toBeVisible();
        const exportedPdfPath = await savedPath(window, "Checked 100 Export.pdf");
        const exportedPdfBuf = await readFile(exportedPdfPath);
        expect(exportedPdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
        expect(exportedPdfBuf.byteLength).toBeGreaterThan(2048);
        const pdfMs = Date.now() - pdfStart;
        const pdfWarningEn = await unmarked.innerText();

        await setLanguage(window, "zh-CN");
        const pdfWarningZh = await unmarked.innerText();
        expect(pdfWarningZh).toContain("导出时没有标记");
        await setLanguage(window, "en");

        // 3. Switch back to Word via "Export as Word instead", then turn check comments OFF
        await pointAndClick(window, result.getByTestId("export-unmarked-word"));
        await expect(result.getByTestId("export-comments")).toBeVisible();
        await openExportOptions(window);
        const sheet = window.getByTestId("export-dialog");
        await sheet.getByTestId("export-format").selectOption("docx");
        await sheet.getByTestId("export-comment-failed-checks").uncheck();
        await sheet.getByTestId("export-save").click();
        await expect(sheet).toBeHidden();
        await exportFromMenu(window, "docx");
        await expect(unmarked).toBeVisible();
        const plainDocxPath = await savedPath(window, "Checked 100 Export 3.docx");
        const plainDocxBuf = await readFile(plainDocxPath);
        const plainVal = validateDocxPackage(plainDocxBuf);
        expect(plainVal.valid).toBe(true);
        expect(plainVal.stats.commentIds.length).toBe(0);

        recordMetric({
          caseId: "case-19-export-marks-100",
          docxMs,
          pdfMs,
          docxCommentLabel,
          exportedCommentsCount: validation.stats.commentIds.length,
          pdfWarningEn,
          pdfWarningZh,
          docxValidWithComments: validation.valid,
          docxValidWithoutComments: plainVal.valid,
          pass: true,
        });
      } finally {
        await app.close();
      }
    } finally {
      for (const f of [dataDir, sources, home, out, bin]) await removeDataFolder(f);
    }
  });

  test("Case 20: Word round trip (EN & zh-CN) — tables, pictures, numbered headings, footnotes, endnotes, edit, export & OOXML validation", async () => {
    for (const lang of ["en", "zh-CN"] as const) {
      const dataDir = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const out = await realpath(await createDataFolder());
      const files = await realpath(await createDataFolder());

      try {
        const fixture = buildRoundTripDocx(lang);
        const filename =
          lang === "zh-CN" ? "港口运营复核报告.docx" : "Maritime Roundtrip Report.docx";
        const srcPath = join(files, filename);
        await writeFile(srcPath, fixture.buffer);

        const { app, window } = await launchApp(dataDir, { home });
        try {
          await dismissChatSetup(window);
          await setWindowSize(app, window, 1440, 900);
          await setLanguage(window, lang);
          await interceptOpenDialog(app, srcPath);

          const importStart = Date.now();
          const dialog = await importWordFromMenu(window);
          await dialog.getByTestId("word-import-confirm").click();
          await expect(dialog).toBeHidden();
          const importMs = Date.now() - importStart;

          const editor = window.getByTestId("mind-editor");
          await expect(editor.locator("h1, h2")).toHaveCount(3);
          await expect(editor.locator("table")).toHaveCount(1);
          await expect(editor.locator("img.mind-image")).toHaveCount(2);

          // Edit the Note: add a new paragraph at the end
          const addedLine =
            lang === "zh-CN"
              ? "编辑新增段落：2026 年第一季度复核结论已补充。"
              : "Edited addition: Q1 2026 audit verification appendix included.";
          await editor.locator(":scope > p").last().click();
          await window.keyboard.press("End");
          await window.keyboard.press("Enter");
          await window.keyboard.type(addedLine);
          await expect(editor).toContainText(addedLine);

          // Export back to .docx
          await setOutputLocation(window, out);
          const exportStart = Date.now();
          await exportFromMenu(window, "docx");
          const exportDone = window.getByTestId("export-result").getByTestId("export-done");
          await expect(exportDone).toContainText(filename, { timeout: 30_000 });
          const exportedPath = (await exportDone.getAttribute("title")) ?? "";
          const exportMs = Date.now() - exportStart;

          const exportedBytes = await readFile(exportedPath);
          const validation = validateDocxPackage(exportedBytes);
          const originalStructure = extractDocxStructure(fixture.buffer);
          const exportedStructure = extractDocxStructure(exportedBytes);

          // In-place structural comparison:
          // 1. Exact block count (catches doubled body or dropped blocks: original + 1 added paragraph)
          expect(
            exportedStructure.length,
            `Expected ${originalStructure.length + 1} blocks, got ${exportedStructure.length}`,
          ).toBe(originalStructure.length + 1);
          // 2. Last block is the newly typed paragraph
          const lastBlock = exportedStructure.at(-1);
          expect(lastBlock?.kind).toBe("paragraph");
          if (lastBlock?.kind === "paragraph") {
            expect(lastBlock.text).toBe(addedLine);
          }
          // 3. Compare EVERY original block in place: heading level, text, table cells by (row, col),
          //    images by exact SHA-256 hash in exact block order, footnote & endnote references anchored
          //    to their exact paragraphs, original comment, and tracked insertion!
          for (let bi = 0; bi < originalStructure.length; bi++) {
            const orig = originalStructure[bi]!;
            const exp = exportedStructure[bi]!;
            expect(exp.kind, `block ${bi} kind`).toBe(orig.kind);
            if (orig.kind === "table" && exp.kind === "table") {
              expect(exp.rows, `block ${bi} table cells in place`).toEqual(orig.rows);
            } else if (orig.kind === "paragraph" && exp.kind === "paragraph") {
              expect(exp.headingLevel, `block ${bi} heading level`).toBe(orig.headingLevel);
              expect(exp.text, `block ${bi} text`).toBe(orig.text);
              expect(exp.imageHashes, `block ${bi} image hashes in place`).toEqual(
                orig.imageHashes,
              );
              expect(exp.footnoteTexts, `block ${bi} footnote refs in place`).toEqual(
                orig.footnoteTexts,
              );
              expect(exp.endnoteTexts, `block ${bi} endnote refs in place`).toEqual(
                orig.endnoteTexts,
              );
              expect(exp.commentTexts, `block ${bi} comments in place`).toEqual(orig.commentTexts);
              expect(exp.insertedTexts, `block ${bi} tracked insertions in place`).toEqual(
                orig.insertedTexts,
              );
              expect(exp.deletedTexts, `block ${bi} tracked deletions in place`).toEqual(
                orig.deletedTexts,
              );
            }
          }

          const exportedParts = unzip(exportedBytes);
          const footnotesXml = exportedParts.has("word/footnotes.xml")
            ? part(exportedParts, "word/footnotes.xml")
            : "";
          const endnotesXml = exportedParts.has("word/endnotes.xml")
            ? part(exportedParts, "word/endnotes.xml")
            : "";

          const missingHeadings = fixture.expectedHeadings.filter(
            (h) => !validation.stats.bodyText.includes(h),
          );
          const missingParagraphs = fixture.expectedParagraphs.filter(
            (p) => !validation.stats.bodyText.includes(p),
          );
          const missingCells = fixture.expectedTableCells.filter(
            (c) => !validation.stats.tableCells.some((tc) => tc.includes(c)),
          );
          const missingFootnotes = fixture.expectedFootnotes.filter(
            (fn) => !footnotesXml.includes(fn),
          );
          const missingEndnotes = fixture.expectedEndnotes.filter(
            (en) => !endnotesXml.includes(en),
          );
          const exportedMedia = extractDocxMediaBuffers(exportedBytes);
          const missingImages = fixture.expectedImages
            .map((img, i) => ({ img, i }))
            .filter(({ img }) => !exportedMedia.some((m) => m.equals(img)))
            .map(({ i }) => i);
          const editPreserved = validation.stats.bodyText.includes(addedLine);

          recordMetric({
            caseId: `case-20-word-roundtrip-${lang}`,
            lang,
            importMs,
            exportMs,
            ooxmlValid: validation.valid,
            ooxmlErrors: validation.errors,
            imagesPreserved: validation.stats.imageParts.length,
            tablesPreserved: validation.stats.tableCount,
            footnotesCount: validation.stats.footnoteIds.length,
            endnotesCount: validation.stats.endnoteIds.length,
            missingHeadings,
            missingParagraphs,
            missingCells,
            missingFootnotes,
            missingEndnotes,
            missingImages,
            editPreserved,
            pass:
              validation.valid &&
              missingHeadings.length === 0 &&
              missingParagraphs.length === 0 &&
              missingCells.length === 0 &&
              missingFootnotes.length === 0 &&
              missingEndnotes.length === 0 &&
              missingImages.length === 0 &&
              editPreserved,
          });

          expect(validation.valid, `OOXML errors: ${validation.errors.join("; ")}`).toBe(true);
          expect(missingHeadings).toEqual([]);
          expect(missingParagraphs).toEqual([]);
          expect(missingCells).toEqual([]);
          expect(missingFootnotes).toEqual([]);
          expect(missingEndnotes).toEqual([]);
          expect(missingImages).toEqual([]);
          expect(editPreserved).toBe(true);
        } finally {
          await app.close();
        }
      } finally {
        for (const f of [dataDir, home, out, files]) await removeDataFolder(f);
      }
    }
  });

  test("Case 21: Sharing a page — 100 Citations (EN & zh-CN, cards on/off, CSP, keyboard & 375px mobile sheet)", async () => {
    for (const lang of ["en", "zh-CN"] as const) {
      const dataDir = await createDataFolder();
      const sources = await realpath(await createDataFolder());
      const home = await realpath(await createDataFolder());
      const out = await realpath(await createDataFolder());

      try {
        const docPath = join(sources, lang === "zh-CN" ? "港务总账.txt" : "Harbour Ledger.txt");
        const corpusLines = Array.from({ length: 100 }, (_, i) =>
          lang === "zh-CN"
            ? `第 ${i + 1} 条记录：青港第 ${(i % 5) + 1} 泊位接靠船只 ${500 + i * 10} 艘次。`
            : `Line ${i + 1}: Alderwick Berth ${(i % 5) + 1} handled ${500 + i * 10} cargo vessels.`,
        );
        await writeFile(docPath, `${corpusLines.join("\n")}\n`);

        const { app, window } = await launchApp(dataDir, { home });
        try {
          await dismissChatSetup(window);
          await setWindowSize(app, window, 1440, 900);
          await setLanguage(window, lang);
          await addDocuments(window, [docPath]);
          const [doc] = await window.evaluate(() =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
          );
          expect(doc).toBeDefined();

          await newMind(window);
          const title = lang === "zh-CN" ? "百条引文分享页" : "Hundred Citations Share";
          await nameMind(window, title);
          const mindId = await window.getByTestId("mind-pane").getAttribute("data-mind-id");
          expect(mindId).toBeTruthy();

          // Build a 100-Citation Note with mix of found, not-found, and contradicted states
          const blocks = corpusLines.map((lineText, idx) => {
            const check: "found" | "not-found" = idx % 10 === 9 ? "not-found" : "found";
            const attr: CitationAttributes = {
              passageId: `p-${idx + 1}`,
              documentId: doc!.id,
              documentName: doc!.name,
              contentHash: doc!.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: { kind: "lines", from: idx + 1, to: idx + 1 },
              quote: check === "found" ? lineText : `Missing quote ${idx + 1}`,
              check,
              checkReason: check === "found" ? null : "quote-not-on-pages",
            };
            return mindNode("paragraph", { id: randomUUID() }, [
              `${lineText} `,
              mindNode("citation", { ...attr }),
            ]);
          });

          await window.evaluate(
            async ({ id, bytes }) => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await bridge.applyMindUpdate(id, new Uint8Array(bytes));
            },
            { id: mindId!, bytes: Array.from(blocksUpdate(blocks)) },
          );
          await expect(window.getByTestId("mind-editor").getByTestId("citation")).toHaveCount(100);
          await setOutputLocation(window, out);

          // Share with Citation cards ON
          await openShareSheet(window);
          const sheet = window.getByTestId("share-dialog");
          await expect(sheet).toBeVisible();
          const shareStart = Date.now();
          await pointAndClick(window, sheet.getByTestId("share-save"));
          await expect(sheet).toBeHidden();
          const doneEl = window.getByTestId("export-result").getByTestId("export-done");
          await expect(doneEl).toContainText(`${title}.html`, { timeout: 30_000 });
          const savedHtmlPath = (await doneEl.getAttribute("title")) ?? "";
          expect(savedHtmlPath).toBeTruthy();
          const shareMs = Date.now() - shareStart;

          const page = await openSavedPage(app, savedHtmlPath);
          // Verify CSP blocks external fetch & zero non-file requests were made
          const fetchResult = await page.evaluate(() =>
            fetch("https://example.com/").then(
              () => "loaded",
              () => "refused",
            ),
          );
          expect(fetchResult).toBe("refused");
          const reqs = await requestsMade(app);
          expect(reqs.filter((url) => !url.startsWith("file:"))).toEqual([]);

          const markers = page.locator("main a.cite");
          await expect(markers).toHaveCount(100);

          // Open first and last Citation cards via click & keyboard
          await markers.first().click();
          await expect(page.locator(".card:not([hidden])")).toBeVisible();
          await page.keyboard.press("ArrowRight");
          await expect(page.locator(".card:not([hidden])")).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(page.locator(".card:not([hidden])")).toHaveCount(0);

          // Test 375px mobile width sheet layout
          const bw = await app.browserWindow(page);
          await bw.evaluate((win) => win.setContentSize(375, 700));
          await markers.first().click();
          const mobileCard = page.locator(".card:not([hidden])");
          await expect(mobileCard).toBeVisible();
          const mobileBox = await mobileCard.boundingBox();
          expect(mobileBox && mobileBox.width <= 375).toBe(true);
          await page.close();

          // Share with Citation cards OFF: saves plain HTML with no embedded cards
          await openShareSheet(window);
          const sheetOff = window.getByTestId("share-dialog");
          await expect(sheetOff).toBeVisible();
          const cardsToggle = sheetOff.getByTestId("export-citation-cards");
          await pointAndClick(window, cardsToggle);
          await expect(cardsToggle).not.toBeChecked();
          await expect(sheetOff.getByTestId("share-contents")).toHaveCount(0);
          await pointAndClick(window, sheetOff.getByTestId("share-save"));
          await expect(sheetOff).toBeHidden();
          const doneOff = window.getByTestId("export-result").getByTestId("export-done");
          await expect(doneOff).toContainText(".html", { timeout: 30_000 });
          const savedOffPath = (await doneOff.getAttribute("title")) ?? "";
          expect(savedOffPath).toBeTruthy();
          const pageOff = await openSavedPage(app, savedOffPath);
          await expect(pageOff.locator(".card")).toHaveCount(0);
          await pageOff.close();

          recordMetric({
            caseId: `case-21-share-page-100-${lang}`,
            lang,
            shareMs,
            citationsCount: 100,
            cspBlockedFetch: fetchResult === "refused",
            externalRequests: reqs.filter((url) => !url.startsWith("file:")).length,
            mobileWidthFits: Boolean(mobileBox && mobileBox.width <= 375),
            cardsOffVerified: true,
            pass: true,
          });
        } finally {
          await app.close();
        }
      } finally {
        for (const f of [dataDir, sources, home, out]) await removeDataFolder(f);
      }
    }
  });
});
