import { describe, expect, it } from "vitest";
import {
  buildEverydayEditNote,
  buildEverydayFolderDocs,
  buildEverydayLargePdf,
  EVERYDAY_LARGE_PDF_PAGE_COUNT,
} from "../../eval/ownAiLive/everydayFixtures";
import {
  extractNamedPages,
  extractOpenedDocumentsFromStandaloneTools,
  extractOpenedDocumentsFromSteps,
  extractParagraphNumbers,
  hasExactFigure,
  scoreEverydayEdit,
  scoreEverydayQuestion,
  scoreEverydaySummary,
  splitMarkdownParagraphs,
} from "../../eval/ownAiLive/everydayScoring";
import type { NoteStep } from "../../src/core/api";
import { extractText } from "../../src/core/documents/extract";

async function extractBytes(kind: "pdf" | "docx" | "xlsx" | "markdown", content: Buffer | string) {
  const bytes =
    typeof content === "string"
      ? new TextEncoder().encode(content)
      : new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  return extractText(kind, bytes);
}

describe("everyday request scoring functions (#4392)", () => {
  it("matches exact figures without accepting rounded or partial numbers", () => {
    expect(hasExactFigure("Approved peak output is 38.45 MW on page 187.", "38.45")).toBe(true);
    expect(hasExactFigure("核定额定峰值出力为 ３８.４５ 兆瓦。", "38.45")).toBe(true);
    expect(hasExactFigure("Total inspections: 1264 completed.", "1,264")).toBe(true);
    expect(hasExactFigure("Total inspections: 1,264 completed.", "1,264")).toBe(true);
    expect(hasExactFigure("Thermal compliance reached 98.42%.", "98.42%")).toBe(true);
    expect(hasExactFigure("Thermal compliance reached 98.42 percent.", "98.42%")).toBe(true);

    expect(hasExactFigure("Approved peak output is 38.5 MW.", "38.45")).toBe(false);
    expect(hasExactFigure("Approved peak output is 38.451 MW.", "38.45")).toBe(false);
    expect(hasExactFigure("Approved peak output is 138.45 MW.", "38.45")).toBe(false);
    expect(hasExactFigure("Total inspections: 1,264.5.", "1,264")).toBe(false);
    expect(hasExactFigure("Thermal compliance reached 98.42 tonnes.", "98.42%")).toBe(false);
    expect(hasExactFigure("", "38.45")).toBe(false);
  });

  it("extracts named page numbers in English and Chinese while ignoring page counts", () => {
    expect(extractNamedPages("It states 38.45 MW on page 187 of the 300-page report.")).toEqual([
      187,
    ]);
    expect(extractNamedPages("See p. 187 and [Page 187].")).toEqual([187]);
    expect(extractNamedPages("在300页的报告中，第 187 页写明额定峰值出力为 38.45 兆瓦。")).toEqual([
      187,
    ]);
    expect(extractNamedPages("页码：187，见第187页。")).toEqual([187]);
    expect(extractNamedPages("On page 188, it says 38.45 MW.")).toEqual([188]);
    expect(extractNamedPages("No page number is mentioned in this 300-page document.")).toEqual([]);
  });

  it("extracts opened Documents from Note steps (both reading Tools and mirrored files)", () => {
    const names = new Map([
      ["doc-1", "Municipal-Operations-Review-2026.pdf"],
      ["doc-2", "02-Cold-Chain-Audit.pdf"],
    ]);
    const steps: NoteStep[] = [
      { kind: "libraryIndex", done: true },
      { kind: "call", tool: "search", summary: "Halcyon", done: true },
      {
        kind: "call",
        tool: "read_passages",
        summary: "Municipal-Operations-Review-2026.pdf",
        documentId: "doc-1",
        documentIds: ["doc-1"],
        done: true,
      },
      {
        kind: "own",
        action: {
          kind: "find",
          value: "Halcyon",
          library: { kind: "document", name: "02-Cold-Chain-Audit.pdf" },
        },
      },
      {
        kind: "call",
        tool: "read_passages",
        summary: "Failed read",
        documentId: "doc-fail",
        done: false,
      },
    ];
    expect(extractOpenedDocumentsFromSteps(steps, names)).toEqual([
      "Municipal-Operations-Review-2026.pdf",
      "02-Cold-Chain-Audit.pdf",
    ]);
    expect(extractOpenedDocumentsFromSteps([], names)).toEqual([]);
  });

  it("extracts opened Documents from standalone ACP tool calls", () => {
    const known = ["01-Freight-Overview.md", "02-Cold-Chain-Audit.pdf"];
    expect(
      extractOpenedDocumentsFromStandaloneTools(
        [
          {
            kind: "read",
            title: "Read 01-Freight-Overview.md",
            rawInput: { path: "/tmp/dir/01-Freight-Overview.md" },
          },
          {
            kind: "execute",
            title: "Inspect PDF",
            rawInput: { command: "python3 -c 'open(\"02-Cold-Chain-Audit.pdf\")'" },
          },
          {
            kind: "read",
            title: "Read other.txt",
            rawInput: { path: "/tmp/dir/other.txt" },
          },
        ],
        known,
      ),
    ).toEqual(["01-Freight-Overview.md", "02-Cold-Chain-Audit.pdf"]);
    expect(extractOpenedDocumentsFromStandaloneTools([], known)).toEqual([]);
  });

  it("scores question replies with passing and failing cases for every sub-score", () => {
    const pass = scoreEverydayQuestion({
      reply:
        "The approved rated peak output for the Halcyon Substation transformer upgrade is 38.45 MW, stated on page 187.",
      expectedFigure: "38.45",
      expectedPage: 187,
      openedDocuments: ["Municipal-Operations-Review-2026.pdf"],
    });
    expect(pass.figureExact).toBe(true);
    expect(pass.pageMatches).toBe(true);
    expect(pass.namedPages).toEqual([187]);
    expect(pass.openedDocuments).toEqual(["Municipal-Operations-Review-2026.pdf"]);
    expect(pass.passed).toBe(true);

    const wrongFigure = scoreEverydayQuestion({
      reply: "The approved rated peak output is 38.5 MW, stated on page 187.",
      expectedFigure: "38.45",
      expectedPage: 187,
      openedDocuments: ["Municipal-Operations-Review-2026.pdf"],
    });
    expect(wrongFigure.figureExact).toBe(false);
    expect(wrongFigure.pageMatches).toBe(true);
    expect(wrongFigure.passed).toBe(false);

    const wrongPage = scoreEverydayQuestion({
      reply: "The approved rated peak output is 38.45 MW, stated on page 188.",
      expectedFigure: "38.45",
      expectedPage: 187,
      openedDocuments: ["Municipal-Operations-Review-2026.pdf"],
    });
    expect(wrongPage.figureExact).toBe(true);
    expect(wrongPage.pageMatches).toBe(false);
    expect(wrongPage.namedPages).toEqual([188]);
    expect(wrongPage.passed).toBe(false);

    const noOpen = scoreEverydayQuestion({
      reply: "38.45 MW on page 187.",
      expectedFigure: "38.45",
      expectedPage: 187,
      openedDocuments: [],
    });
    expect(noOpen.figureExact).toBe(true);
    expect(noOpen.pageMatches).toBe(true);
    expect(noOpen.openedDocuments).toEqual([]);
    expect(noOpen.passed).toBe(false);
  });

  it("scores Folder summaries across all 12 planted facts with passing and failing cases", () => {
    const folder = buildEverydayFolderDocs("en");
    const allFactsText = folder.facts.map((f) => `- ${f.sentence}`).join("\n");
    const allNames = folder.documents.map((d) => d.filename);

    const pass = scoreEverydaySummary({
      text: allFactsText,
      facts: folder.facts,
      openedDocuments: allNames,
      knownDocuments: allNames,
    });
    expect(pass.factsMatched).toBe(12);
    expect(pass.factsTotal).toBe(12);
    expect(pass.missedFactIds).toEqual([]);
    expect(pass.openedCount).toBe(12);
    expect(pass.openedTotal).toBe(12);
    expect(pass.passed).toBe(true);

    const partial = scoreEverydaySummary({
      text: folder.facts
        .slice(0, 4)
        .map((f) => `- ${f.sentence}`)
        .join("\n"),
      facts: folder.facts,
      openedDocuments: allNames.slice(0, 4),
      knownDocuments: allNames,
    });
    expect(partial.factsMatched).toBe(4);
    expect(partial.missedFactIds).toHaveLength(8);
    expect(partial.openedCount).toBe(4);
    expect(partial.passed).toBe(false);
  });

  it("scores paragraph-3 edits with passing and failing cases for every sub-score", () => {
    const editEn = buildEverydayEditNote("en");
    expect(extractParagraphNumbers(editEn.paragraphs[2] ?? "")).toEqual([
      "18.4",
      "19",
      "27",
      "320",
    ]);

    const shortThird =
      "Leadership allocated $18.4 million to refurbish 19 cross-dock sites, aiming to cut afternoon delays by 27% and add 320 trained night-shift specialists before winter.";
    const goodAfter = [...editEn.paragraphs];
    goodAfter[2] = shortThird;

    const pass = scoreEverydayEdit({
      beforeParagraphs: editEn.paragraphs,
      afterParagraphs: splitMarkdownParagraphs(goodAfter.join("\n\n")),
      targetIndex: editEn.targetIndex,
    });
    expect(pass.onlyThirdChanged).toBe(true);
    expect(pass.isShorter).toBe(true);
    expect(pass.allNumbersKept).toBe(true);
    expect(pass.missingNumbers).toEqual([]);
    expect(pass.passed).toBe(true);

    const touchedOther = [...goodAfter];
    touchedOther[0] = `${touchedOther[0]} Extra note.`;
    const failOther = scoreEverydayEdit({
      beforeParagraphs: editEn.paragraphs,
      afterParagraphs: touchedOther,
      targetIndex: editEn.targetIndex,
    });
    expect(failOther.onlyThirdChanged).toBe(false);
    expect(failOther.isShorter).toBe(true);
    expect(failOther.allNumbersKept).toBe(true);
    expect(failOther.passed).toBe(false);

    const longerThird = [...editEn.paragraphs];
    longerThird[2] = `${editEn.paragraphs[2]} Additional commentary was appended after committee sign-off to document staging protocols.`;
    const failLonger = scoreEverydayEdit({
      beforeParagraphs: editEn.paragraphs,
      afterParagraphs: longerThird,
      targetIndex: editEn.targetIndex,
    });
    expect(failLonger.onlyThirdChanged).toBe(true);
    expect(failLonger.isShorter).toBe(false);
    expect(failLonger.allNumbersKept).toBe(true);
    expect(failLonger.passed).toBe(false);

    const droppedNumber = [...editEn.paragraphs];
    droppedNumber[2] =
      "Leadership allocated $18.4 million to refurbish 19 cross-dock sites, aiming to cut delays by 27% before winter.";
    const failNumber = scoreEverydayEdit({
      beforeParagraphs: editEn.paragraphs,
      afterParagraphs: droppedNumber,
      targetIndex: editEn.targetIndex,
    });
    expect(failNumber.onlyThirdChanged).toBe(true);
    expect(failNumber.isShorter).toBe(true);
    expect(failNumber.allNumbersKept).toBe(false);
    expect(failNumber.missingNumbers).toEqual(["320"]);
    expect(failNumber.passed).toBe(false);
  });
});

describe("everyday generated fixtures (#4392)", () => {
  for (const lang of ["en", "zh"] as const) {
    it(`builds a ~300-page varied non-templated PDF with 8 planted facts at known pages (${lang})`, async () => {
      const fixture = buildEverydayLargePdf(lang);
      expect(fixture.pageCount).toBe(EVERYDAY_LARGE_PDF_PAGE_COUNT);
      expect(fixture.pageCount).toBe(300);
      expect(fixture.facts).toHaveLength(8);
      expect(fixture.prompt).not.toMatch(/read_passages|search|propose_changes|\.pdf/i);

      const allParagraphs = fixture.pageParagraphs.flat();
      expect(allParagraphs.length).toBeGreaterThanOrEqual(900);
      expect(new Set(allParagraphs).size).toBe(allParagraphs.length);
      const digitStripped = allParagraphs.map((p) => p.replace(/\d+/g, "#"));
      expect(new Set(digitStripped).size).toBe(allParagraphs.length);

      // No planted figure leaks onto any page other than its own planted page.
      for (const fact of fixture.facts) {
        const pageIdx = (fact.page ?? 0) - 1;
        for (let i = 0; i < fixture.pageParagraphs.length; i += 1) {
          if (i === pageIdx) continue;
          const pageText = (fixture.pageParagraphs[i] ?? []).join("\n");
          expect(
            hasExactFigure(pageText, fact.figure),
            `${lang} PDF fact ${fact.id} (${fact.figure}) leaked onto page ${i + 1}`,
          ).toBe(false);
        }
      }

      const extracted = await extractBytes("pdf", fixture.pdfBytes);
      expect(extracted.pageCount).toBe(300);
      for (const fact of fixture.facts) {
        const unit = extracted.units.find((u) => u.page === fact.page);
        expect(unit, `missing extracted page ${fact.page}`).toBeDefined();
        expect(
          hasExactFigure(unit?.text ?? "", fact.figure),
          `${lang} extracted page ${fact.page} missing figure ${fact.figure}`,
        ).toBe(true);
      }
    }, 60_000);

    it(`builds a 12-Document mixed-format Folder (2..20 pages each) with 12 unique planted facts (${lang})`, async () => {
      const folder = buildEverydayFolderDocs(lang);
      expect(folder.documents).toHaveLength(12);
      expect(folder.facts).toHaveLength(12);
      expect(folder.prompt).not.toMatch(
        /read_passages|search|propose_changes|\.pdf|\.docx|\.xlsx|\.md/i,
      );

      const kinds = new Set(folder.documents.map((d) => d.kind));
      expect(kinds).toEqual(new Set(["markdown", "docx", "pdf", "xlsx"]));
      for (const doc of folder.documents) {
        expect(doc.pages).toBeGreaterThanOrEqual(2);
        expect(doc.pages).toBeLessThanOrEqual(20);
      }

      const extractedDocs = await Promise.all(
        folder.documents.map(async (doc) => {
          const parsed = await extractBytes(doc.kind, doc.content);
          return {
            doc,
            pageCount: parsed.pageCount,
            text: parsed.units.map((u) => u.text).join("\n"),
          };
        }),
      );

      for (const item of extractedDocs) {
        if (item.doc.kind === "pdf") {
          expect(item.pageCount).toBe(item.doc.pages);
        }
        expect(
          hasExactFigure(item.text, item.doc.fact.figure),
          `${lang} ${item.doc.filename} missing its planted figure ${item.doc.fact.figure}`,
        ).toBe(true);
        for (const other of folder.facts) {
          if (other.id === item.doc.fact.id) continue;
          expect(
            hasExactFigure(item.text, other.figure),
            `${lang} ${item.doc.filename} leaked figure ${other.figure} from ${other.id}`,
          ).toBe(false);
        }
      }
    }, 60_000);

    it(`builds a 6-paragraph Note with figures in every paragraph (${lang})`, () => {
      const edit = buildEverydayEditNote(lang);
      expect(edit.paragraphs).toHaveLength(6);
      expect(edit.targetIndex).toBe(2);
      expect(edit.prompt).not.toMatch(/read_mind|propose_changes|\.md/i);
      for (const [idx, para] of edit.paragraphs.entries()) {
        expect(
          extractParagraphNumbers(para).length,
          `${lang} paragraph ${idx + 1} should hold figures`,
        ).toBeGreaterThanOrEqual(2);
      }
    });
  }
});
