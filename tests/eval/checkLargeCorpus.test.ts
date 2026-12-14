/**
 * Verifies the `check-large` evidence corpus stays strictly reference-only (#4036):
 * - No planted contradicted, not-found, or own-view Note sentence and no deliberately altered
 *   figure appears in any of the four evidence Documents (300-page PDF, 50-page Word file,
 *   1,200-row workbook, 220-fact register).
 * - Every expected-supported sentence's source fact still appears in the evidence Documents.
 * - Default `build50PageWordReport` and `build1200RowWorkbook` keep their planted stress-check
 *   faults untouched for `eval/stress-check`.
 */
import { describe, expect, it } from "vitest";
import { buildCheckLargeCorpus, CHECK_LARGE_SENTENCES } from "../../eval/ownAiLive/checkLarge";
import { build50PageWordReport, build1200RowWorkbook } from "../../eval/stress-check/fixtures";
import { extractText } from "../../src/core/documents/extract";

async function extractCorpusText(
  kind: "pdf" | "docx" | "xlsx" | "markdown",
  content: Buffer | string,
) {
  const bytes =
    typeof content === "string"
      ? new TextEncoder().encode(content)
      : new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  const extracted = await extractText(kind, bytes);
  return {
    pageCount: extracted.pageCount,
    unitCount: extracted.units.length,
    text: extracted.units.map((u) => u.text).join("\n"),
  };
}

describe("check-large reference-only evidence corpus (#4036)", () => {
  for (const lang of ["en", "zh"] as const) {
    // protects=check-large evidence Documents contain only reference facts and never leak planted Note faults or altered figures; fails_when=a contradicted or not-found sentence or its altered figure appears in any evidence Document, or a supported sentence's source fact goes missing
    it(`excludes all planted faults and altered figures from check-large evidence Documents (${lang})`, async () => {
      const corpus = buildCheckLargeCorpus(lang);
      expect(corpus.truth).toHaveLength(CHECK_LARGE_SENTENCES);
      expect(corpus.documents.map((doc) => doc.kind)).toEqual(["pdf", "docx", "xlsx", "markdown"]);

      const extracted = await Promise.all(
        corpus.documents.map(async (doc) => ({
          kind: doc.kind,
          filename: doc.filename,
          ...(await extractCorpusText(doc.kind, doc.content)),
        })),
      );

      const pdf = extracted.find((d) => d.kind === "pdf");
      const docx = extracted.find((d) => d.kind === "docx");
      const xlsx = extracted.find((d) => d.kind === "xlsx");
      const md = extracted.find((d) => d.kind === "markdown");
      if (!pdf || !docx || !xlsx || !md) throw new Error("Missing expected corpus document kind.");

      // Corpus scale and kinds stay intact: 300-page PDF, 50-page Word file, 1,200-row workbook, 220-fact register.
      expect(pdf.pageCount).toBe(300);
      expect(docx.text).toContain(lang === "zh" ? "第 50 节" : "Section 50:");
      expect(xlsx.text).toContain("National Maritime Financial Workbook 2025");
      expect(xlsx.text).toContain("R1200");
      expect(xlsx.text).toContain("Revenue_USD_M");
      expect(md.text).toContain("F220");

      const allText = extracted.map((d) => d.text).join("\n");
      const nonPdfText = [docx.text, xlsx.text, md.text].join("\n");
      const allLines = allText.split(/\r?\n/);

      const contradicted = corpus.truth.filter((item) => item.expected === "contradicted");
      const notFound = corpus.truth.filter((item) => item.expected === "not-found");
      const ownView = corpus.truth.filter((item) => item.expected === "own-view");
      const supported = corpus.truth.filter((item) => item.expected === "supported");
      expect(contradicted).toHaveLength(40);
      expect(notFound).toHaveLength(40);
      expect(ownView).toHaveLength(20);
      expect(supported).toHaveLength(100);

      for (const item of contradicted) {
        for (const doc of extracted) {
          expect(
            doc.text.includes(item.text),
            `contradicted sentence #${item.index + 1} leaked into ${doc.filename}`,
          ).toBe(false);
          if (item.wrongFragment) {
            expect(
              doc.text.includes(item.wrongFragment),
              `wrongFragment "${item.wrongFragment}" leaked into ${doc.filename}`,
            ).toBe(false);
          }
        }
        const alteredFigure = item.wrongFragment?.match(/\d+/)?.[0];
        expect(alteredFigure).toBeTruthy();
        if (alteredFigure) {
          const figureWord = new RegExp(`\\b${alteredFigure}\\b`);
          expect(
            figureWord.test(nonPdfText),
            `altered figure ${alteredFigure} (entry #${item.index + 1}) leaked into docx/xlsx/md`,
          ).toBe(false);
          const entryId = `F${String(item.index + 1).padStart(3, "0")}`;
          expect(
            allLines.some((line) => line.includes(entryId) && figureWord.test(line)),
            `entry ${entryId} paired with altered figure ${alteredFigure} in evidence`,
          ).toBe(false);
        }
      }

      for (const item of notFound) {
        const unverifiedId = `U${String(item.index + 1).padStart(3, "0")}`;
        for (const doc of extracted) {
          expect(
            doc.text.includes(item.text),
            `not-found sentence #${item.index + 1} leaked into ${doc.filename}`,
          ).toBe(false);
          expect(
            doc.text.includes(unverifiedId),
            `not-found id ${unverifiedId} leaked into ${doc.filename}`,
          ).toBe(false);
        }
      }
      expect(allText).not.toContain(lang === "zh" ? "极地浮冰" : "Arctic pack ice");

      for (const item of ownView) {
        for (const doc of extracted) {
          expect(
            doc.text.includes(item.text),
            `own-view sentence #${item.index + 1} leaked into ${doc.filename}`,
          ).toBe(false);
        }
      }

      for (const item of supported) {
        expect(item.sourceQuote).toBeTruthy();
        if (item.sourceQuote) {
          expect(
            allText.includes(item.sourceQuote),
            `supported source fact missing for #${item.index + 1}: ${item.sourceQuote}`,
          ).toBe(true);
        }
      }

      // Workbook Audit_Summary total matches the exact reference sum (no planted +500 discrepancy),
      // and both the Word file and workbook carry true reference facts (e.g. Entry F003 = 533).
      const expectedTotalVessels = Array.from({ length: 10 }, (_, i) => 500 + (i + 1) * 11).reduce(
        (sum, n) => sum + n,
        0,
      );
      const expectedTotalRev = Array.from({ length: 10 }, (_, i) => 15 + (i + 1) * 2).reduce(
        (sum, n) => sum + n,
        0,
      );
      expect(docx.text).toContain(lang === "zh" ? "533 艘次" : "533 vessels");
      const totalLine = xlsx.text.split(/\r?\n/).find((line) => line.startsWith("Total\t"));
      expect(totalLine).toBe(`Total\t${expectedTotalVessels}\t${expectedTotalRev}`);
    }, 60_000);
  }

  // protects=eval/stress-check fixtures keep their planted faults when called without referenceOnly; fails_when=default stress-check Word report or workbook drops planted faults
  it("keeps default build50PageWordReport and build1200RowWorkbook unchanged for stress-check", async () => {
    const wordEn = build50PageWordReport("en");
    const wordZh = build50PageWordReport("zh-CN");
    const book = build1200RowWorkbook();
    expect(wordEn.truth).toHaveLength(50);
    expect(wordZh.truth).toHaveLength(50);
    expect(book.truth).toHaveLength(20);

    const docxEn = await extractCorpusText("docx", wordEn.buffer);
    const docxZh = await extractCorpusText("docx", wordZh.buffer);
    const xlsx = await extractCorpusText("xlsx", book.buffer);
    expect(docxEn.text).toContain("883 vessels");
    expect(docxEn.text).toContain("Unverified U005");
    expect(docxZh.text).toContain("883 艘次");
    expect(docxZh.text).toContain("编号 U005");
    expect(xlsx.text).toContain("Unverified U005");
    expect(xlsx.text).toContain("Entry F003\t883\t21");
    const defaultTotalLine = xlsx.text.split(/\r?\n/).find((line) => line.startsWith("Total\t"));
    expect(defaultTotalLine).toBe("Total\t6305\t760");
  }, 60_000);
});
