import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { ClaimCheckAttributes, CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { parseCsv } from "../tests/helpers/csv";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  interceptOpenPath,
  launchApp,
  markShownFor,
  motionSettled,
  nameMind,
  newMind,
  openExportMore,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useOutputLocation as setOutputDir,
  setWindowSize,
} from "./app";

/*
 * Check card and exported check record wording for rows 1 to 4:
 * 1. A Partly supported sentence whose search also touched a Not cited file keeps its own verdict,
 *    explanation and quote on the card and in the record instead of blaming the working file.
 * 2. A Needs re-check sentence shows why it needs re-checking (never stale old says) and is
 *    counted as Needs re-check in the record summary rather than Not checked.
 * 3. Pure own-workings, cited-case-unchecked on Supported, and nearest-passage differs each explain
 *    why in the record's Details / 核对说明 column.
 * 4. Exported records speak in third-person reader voice ("The Documents checked", "the AI").
 */

const CHECKED_AT = "2026-11-14T09:30:00.000Z";

const REPORT_PDF = buildPdf([
  {
    lines: [
      "Annual Report 2025",
      "Gross margin in Europe was 18.4% in 2025; North America was not yet disclosed.",
      "Total revenue for 2025 was £420 million.",
      "The court set the fee cap at £500.",
    ],
  },
]);

const WORKING_PDF = buildPdf([
  {
    lines: ["Working Notes", "Internal target is to cut delivery time in half in 2026."],
  },
]);

const COPY = {
  en: {
    noteTitle: "Check words",
    docName: "Annual Report 2025",
    ownName: "Working Notes",
    partlySentence: "Gross margin in Europe was 18.4% and in North America was 21.0%.",
    partlyQuote: "Gross margin in Europe was 18.4% in 2025; North America was not yet disclosed.",
    partlySays: "The Document supports 18.4% in Europe, not 21.0% for North America.",
    ownSentence: "Internal target is to cut delivery time in half in 2026.",
    caseSentence: "Smith v. Jones set the fee cap at £500.",
    caseQuote: "The court set the fee cap at £500.",
    coversSentence: "Total revenue was £420 million and grew in every region.",
    noQuoteSentence: "Cash reserves doubled in December.",
    exportEntry: "Export check record",
    csvFile: "Check record – Check words.csv",
    pdfFile: "Check record – Check words.pdf",
    colKind: "Kind",
    colSentence: "Sentence",
    colResult: "Result",
    colDetails: "Details",
    summarySentences: "Sentences",
    partlyBadge: translate("en", "claim.state.partly-supported"),
    recheckBadge: translate("en", "claim.state.needs-recheck"),
    recheckReason: translate("en", "claim.recheck.document-not-cited"),
    recheckLabel: translate("en", "aiStatement.sentences.recheck"),
    supportedLabel: translate("en", "aiStatement.sentences.supported"),
    ownWorkingsDetails: translate("en", "checkRecord.ownWorkings"),
    citedCaseDetails: translate("en", "export.comment.sentence.citedCaseUnchecked"),
    noQuoteDetails: translate("en", "checkRecord.reason.no-quote"),
  },
  "zh-CN": {
    noteTitle: "核对说明示例",
    docName: "Annual Report 2025",
    ownName: "Working Notes",
    partlySentence: "2025年欧洲区毛利率为 18.4%，北美区为 21.0%。",
    partlyQuote: "Gross margin in Europe was 18.4% in 2025; North America was not yet disclosed.",
    partlySays: "文档支持欧洲区毛利率 18.4%，未给出北美区 21.0%。",
    ownSentence: "内部目标是在2026年将交付周期缩短一半。",
    caseSentence: "Smith v. Jones 将费用上限设为 500 英镑。",
    caseQuote: "The court set the fee cap at £500.",
    coversSentence: "2025年总收入为 4.2 亿英镑，并在各区域均实现增长。",
    noQuoteSentence: "12 月现金储备翻倍。",
    exportEntry: "导出核对记录",
    csvFile: "核对记录 – 核对说明示例.csv",
    pdfFile: "核对记录 – 核对说明示例.pdf",
    colKind: "类型",
    colSentence: "句子",
    colResult: "核对结果",
    colDetails: "核对说明",
    summarySentences: "句子",
    partlyBadge: translate("zh-CN", "claim.state.partly-supported"),
    recheckBadge: translate("zh-CN", "claim.state.needs-recheck"),
    recheckReason: translate("zh-CN", "claim.recheck.document-not-cited"),
    recheckLabel: translate("zh-CN", "aiStatement.sentences.recheck"),
    supportedLabel: translate("zh-CN", "aiStatement.sentences.supported"),
    ownWorkingsDetails: translate("zh-CN", "checkRecord.ownWorkings"),
    citedCaseDetails: translate("zh-CN", "export.comment.sentence.citedCaseUnchecked"),
    noQuoteDetails: translate("zh-CN", "checkRecord.reason.no-quote"),
  },
} as const;

let dataDir: string;
let sources: string;
let out: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  out = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(out);
});

async function snap(window: Page, path: string) {
  await motionSettled(window);
  await window.screenshot({ path });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`check card and check record wording for rows 1 to 4 (${language})`, async () => {
    const testInfo = test.info();
    const copy = COPY[language];
    const reportPath = join(sources, `${copy.docName}.pdf`);
    const ownPath = join(sources, `${copy.ownName}.pdf`);
    await writeFile(reportPath, REPORT_PDF);
    await writeFile(ownPath, WORKING_PDF);

    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1280, 840);
      await setLanguage(window, language);
      await addDocuments(window, [reportPath, ownPath]);
      await setOutputDir(window, out);

      const docs = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const reportDoc = docs.find((d) => d.name === copy.docName);
      const ownDoc = docs.find((d) => d.name === copy.ownName);
      expect(reportDoc).toBeDefined();
      expect(ownDoc).toBeDefined();
      if (!reportDoc || !ownDoc) return;

      await window.evaluate(
        (id) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setNotCited(id, true),
        ownDoc.id,
      );

      await newMind(window);
      await nameMind(window, copy.noteTitle);

      await window.evaluate(
        ({ reportDoc: mainDoc, ownDoc: workDoc, c, checkedAt }) => {
          const editor = (globalThis as unknown as { __editor?: Editor }).__editor;
          if (!editor) throw new Error("Editor not exposed");
          const cite = (quote: string) => ({
            passageId: "p-1",
            documentId: mainDoc.id,
            documentName: mainDoc.name,
            contentHash: mainDoc.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote,
            check: "found" as const,
            checkReason: null,
          });
          const base = (
            id: string,
            text: string,
            overrides: Partial<ClaimCheckAttributes>,
          ): ClaimCheckAttributes => ({
            id,
            request: `req-${id}`,
            action: "check-against-documents",
            text,
            state: "unsupported",
            scope: { folderId: null, widened: false },
            evidence: null,
            says: null,
            calculation: null,
            unsupported: null,
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
            versions: [{ documentId: mainDoc.id, contentHash: mainDoc.contentHash }],
            checkedAt,
            providerId: "ollama",
            modelId: "local-model",
            reason: null,
            detail: null,
            ...overrides,
          });
          const para = (text: string, attrs: ClaimCheckAttributes) => ({
            type: "paragraph",
            content: [{ type: "text", text, marks: [{ type: "claimCheck", attrs }] }],
          });
          editor.commands.setContent({
            type: "doc",
            content: [
              para(
                c.partlySentence,
                base("partly", c.partlySentence, {
                  state: "unsupported",
                  says: "Stale explanation that must not show after re-check.",
                  unsupported: {
                    word: "partly-supported",
                    reason: c.partlySays,
                    covered: null,
                    uncovered: null,
                    found: true,
                    quoted: cite(c.partlyQuote),
                  },
                  excluded: [
                    { documentId: workDoc.id, documentName: workDoc.name, reason: "own-workings" },
                  ],
                }),
              ),
              para(
                c.ownSentence,
                base("own", c.ownSentence, {
                  state: "unsupported",
                  unsupported: { word: "not-found", reason: null, covered: null, uncovered: null },
                  excluded: [
                    { documentId: workDoc.id, documentName: workDoc.name, reason: "own-workings" },
                  ],
                  versions: [],
                }),
              ),
              para(
                c.caseSentence,
                base("case", c.caseSentence, {
                  state: "supported",
                  evidence: cite(c.caseQuote),
                  citedCaseUnchecked: true,
                }),
              ),
              para(
                c.coversSentence,
                base("covers", c.coversSentence, {
                  state: "unsupported",
                  unsupported: {
                    reason: null,
                    covered: "£420 million revenue",
                    uncovered: "growth in every region",
                  },
                }),
              ),
              para(
                c.noQuoteSentence,
                base("noquote", c.noQuoteSentence, {
                  state: "not-checked",
                  reason: "no-quote",
                  versions: [],
                }),
              ),
            ],
          });
        },
        { reportDoc, ownDoc, c: copy, checkedAt: CHECKED_AT },
      );

      const marks = window.getByTestId("claim-mark");
      await expect(marks).toHaveCount(5);
      const card = window.getByTestId("claim-card");

      // Row 1: Partly supported keeps its verdict, reason and quote even beside an own-workings exclusion.
      await markShownFor(window, marks.nth(0));
      await pointAndClick(window, marks.nth(0));
      await expect(card).toBeVisible();
      await expect(card.getByTestId("claim-badge")).toHaveText(copy.partlyBadge);
      await expect(card.getByTestId("claim-why")).toHaveText(copy.partlySays);
      await expect(card.getByTestId("claim-own-workings")).toHaveCount(0);
      await snap(window, testInfo.outputPath(`after-card-partly-${language}.png`));
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      // Rows 1, 3, 4: Export check record (CSV + PDF) and verify.
      await interceptOpenPath(app);
      await openExportMore(window);
      await pointAndClick(window, window.getByRole("menuitem", { name: copy.exportEntry }));
      const csvPath = join(out, copy.csvFile);
      const pdfPath = join(out, copy.pdfFile);
      await expect
        .poll(async () => {
          try {
            return await readFile(csvPath, "utf8");
          } catch {
            return "";
          }
        })
        .toContain(copy.partlySays);
      const csv1 = await readFile(csvPath, "utf8");
      const lines1 = parseCsv(csv1);
      const headerAt = lines1.findIndex((r) => r[0] === copy.colKind);
      expect(headerAt).toBeGreaterThan(-1);
      const header = lines1[headerAt] ?? [];
      const rowMap = (sentence: string) => {
        const found = lines1
          .slice(headerAt + 1)
          .find((r) => r[header.indexOf(copy.colSentence)] === sentence);
        return found ? Object.fromEntries(header.map((h, i) => [h, found[i] ?? ""])) : undefined;
      };
      expect(rowMap(copy.ownSentence)?.[copy.colDetails]).toBe(copy.ownWorkingsDetails);
      expect(rowMap(copy.caseSentence)?.[copy.colResult]).toBe(copy.supportedLabel);
      expect(rowMap(copy.caseSentence)?.[copy.colDetails]).toBe(copy.citedCaseDetails);
      expect(rowMap(copy.noQuoteSentence)?.[copy.colDetails]).toBe(copy.noQuoteDetails);
      expect(csv1).not.toContain("Your Documents");
      expect(csv1).not.toContain("你的文档");
      expect(csv1).not.toContain("your AI");
      expect(csv1).not.toContain("你的 AI");

      // Open the exported PDF in a temporary page to screenshot the Check record visual output.
      await addDocuments(window, [pdfPath]);
      const pdfRow = window
        .getByTestId("library-list")
        .getByText(copy.pdfFile.replace(/\.pdf$/u, ""));
      await pointAndClick(window, pdfRow);
      await expect(window.getByTestId("viewer-pdf")).toBeVisible();
      await snap(window, testInfo.outputPath(`after-record-${language}.png`));

      // Row 2: Mark Annual Report Not cited -> sentences flip to Needs re-check.
      await pointAndClick(window, window.getByRole("tab", { name: copy.noteTitle }));
      await window.evaluate(
        (id) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setNotCited(id, true),
        reportDoc.id,
      );
      await markShownFor(window, marks.nth(0));
      await pointAndClick(window, marks.nth(0));
      await expect(card).toBeVisible();
      await expect(card.getByTestId("claim-badge")).toHaveText(copy.recheckBadge);
      await expect(card.getByTestId("claim-reason")).toHaveText(copy.recheckReason);
      await snap(window, testInfo.outputPath(`after-card-recheck-${language}.png`));
      await window.keyboard.press("Escape");

      await openExportMore(window);
      await pointAndClick(window, window.getByRole("menuitem", { name: copy.exportEntry }));
      const csv2Path = join(out, copy.csvFile.replace(/\.csv$/u, " 2.csv"));
      const pdf2Path = join(out, copy.pdfFile.replace(/\.pdf$/u, " 2.pdf"));
      await expect
        .poll(async () => {
          try {
            return await readFile(csv2Path, "utf8");
          } catch {
            return "";
          }
        })
        .toContain(copy.recheckReason);
      const csv2 = await readFile(csv2Path, "utf8");
      expect(csv2).toContain(`${copy.recheckLabel} 3`);
      expect(csv2).not.toContain("Stale explanation");

      await addDocuments(window, [pdf2Path]);
      const pdf2Row = window
        .getByTestId("library-list")
        .getByText(copy.pdfFile.replace(/\.pdf$/u, " 2"));
      await pointAndClick(window, pdf2Row);
      await expect(window.getByTestId("viewer-pdf")).toBeVisible();
      await snap(window, testInfo.outputPath(`after-record-recheck-${language}.png`));
    } finally {
      await app.close();
    }
  });
}
