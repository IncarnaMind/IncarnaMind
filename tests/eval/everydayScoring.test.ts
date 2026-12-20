import { describe, expect, it } from "vitest";
import {
  type EverydayReport,
  type EverydayRunResult,
  renderEverydayMarkdown,
  summarizeEverydayMedians,
} from "../../eval/ownAiLive/everyday";
import {
  buildEverydayEditNote,
  buildEverydayFolderDocs,
  buildEverydayLargePdf,
  EVERYDAY_LARGE_PDF_PAGE_COUNT,
} from "../../eval/ownAiLive/everydayFixtures";
import {
  detectReplyFormError,
  detectWireProgramError,
  extractNamedPages,
  extractOpenedDocumentsFromStandaloneTools,
  extractOpenedDocumentsFromSteps,
  extractParagraphNumbers,
  formatProgramError,
  hasExactFigure,
  scoreEverydayEdit,
  scoreEverydayQuestion,
  scoreEverydaySummary,
  splitMarkdownParagraphs,
} from "../../eval/ownAiLive/everydayScoring";
import { buildRequestProfile } from "../../eval/ownAiLive/stretches";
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

describe("everyday program error detection, scoring, and medians (#4392)", () => {
  it("detects wire stopReason, JSON-RPC error, update error, Claude/Codex error, and reply-form errors", () => {
    // 1. Wire stopReason !== "end_turn" catches plain error text without matching prose wording.
    const stopSignal = detectWireProgramError({
      wireEvents: [{ tsMs: 100, kind: "response:session/prompt", stopReason: "error" }],
      reply: "the file or media data is empty, corrupted, or malformed",
      programId: "antigravity",
    });
    expect(stopSignal).toEqual({
      source: "stop-reason",
      stopReason: "error",
      message: "the file or media data is empty, corrupted, or malformed",
    });
    expect(stopSignal ? formatProgramError(stopSignal) : "").toBe(
      "program error (error): the file or media data is empty, corrupted, or malformed",
    );

    // 2. Direct promptResult stopReason (standalone arm).
    const refusalSignal = detectWireProgramError({
      wireEvents: [],
      promptResult: { stopReason: "refusal" },
      reply: "Cannot process this attachment.",
    });
    expect(refusalSignal).toMatchObject({ source: "stop-reason", stopReason: "refusal" });

    // 3. JSON-RPC error frame on session/prompt.
    const rpcSignal = detectWireProgramError({
      wireEvents: [
        {
          tsMs: 100,
          kind: "response:session/prompt",
          isError: true,
          errorCode: -32000,
          errorMessage: "INVALID_ARGUMENT: malformed workbook",
        },
      ],
      reply: "",
    });
    expect(rpcSignal).toEqual({
      source: "wire-frame",
      message: "INVALID_ARGUMENT: malformed workbook",
    });
    expect(rpcSignal ? formatProgramError(rpcSignal) : "").toBe(
      "program error: INVALID_ARGUMENT: malformed workbook",
    );

    // 4. session/update error frame and Claude/Codex result error frames.
    expect(
      detectWireProgramError({
        wireEvents: [{ tsMs: 50, kind: "error", isError: true, errorMessage: "upstream 503" }],
        reply: "",
      }),
    ).toEqual({ source: "wire-frame", message: "upstream 503" });

    expect(
      detectWireProgramError({
        wireEvents: [
          {
            tsMs: 50,
            kind: "claude.result",
            subtype: "error",
            isError: true,
            errorMessage: "API Error: 529 Overloaded",
          },
        ],
        reply: "",
      }),
    ).toEqual({ source: "wire-frame", message: "API Error: 529 Overloaded" });

    expect(
      detectWireProgramError({
        wireEvents: [
          { tsMs: 50, kind: "codex.turn.failed", isError: true, errorMessage: "quota exceeded" },
        ],
        reply: "",
      }),
    ).toEqual({ source: "wire-frame", message: "quota exceeded" });

    // 5. Recoverable probe errors (session/set_model) and recovered tool errors do not fail a clean turn.
    expect(
      detectWireProgramError({
        wireEvents: [
          {
            tsMs: 10,
            kind: "response:session/set_model",
            isError: true,
            errorMessage: "Method not found",
          },
          { tsMs: 20, kind: "tool_call_update", isError: true, errorMessage: "ENOENT" },
          { tsMs: 30, kind: "response:session/prompt", stopReason: "end_turn", isError: false },
        ],
        reply: "The approved rated peak output is 38.45 MW on page 187.",
        programId: "antigravity",
      }),
    ).toBeNull();

    // 6. Reply-form fallback catches standalone CLI banners and raw JSON error envelopes, not normal prose.
    expect(
      detectReplyFormError(
        "⚠ Individual quota reached. Please upgrade your subscription to increase your limits.",
        "antigravity",
      ),
    ).toMatchObject({ source: "reply-form" });
    expect(detectReplyFormError("API Error: 400 Invalid argument")).toEqual({
      source: "reply-form",
      message: "API Error: 400 Invalid argument",
    });
    expect(
      detectReplyFormError(
        '{"error":{"code":400,"message":"the file or media data is malformed"}}',
      ),
    ).toEqual({
      source: "reply-form",
      message: "the file or media data is malformed",
    });
    expect(
      detectReplyFormError(
        "The log reported: Error: 500 during testing. Approved peak output is 38.45 MW on page 187.",
      ),
    ).toBeNull();
  });

  it("marks failed rows without times in summary tables and excludes them from medians", () => {
    const makeRow = (overrides: {
      repeat: number;
      arm: "note" | "standalone";
      kind: "question" | "summary" | "edit";
      totalMs: number;
      firstWordsMs?: number;
      errors?: string[];
      passed?: boolean;
    }): EverydayRunResult => {
      const errors = overrides.errors ?? [];
      const failed = errors.length > 0;
      const profile = buildRequestProfile({
        repeat: overrides.repeat,
        mode: overrides.arm,
        lang: "en",
        shape: `everyday-${overrides.kind}`,
        label:
          overrides.kind === "summary"
            ? "2: Summary (12-doc Folder)"
            : overrides.kind === "question"
              ? "1: Question (300p PDF)"
              : "3: Edit (3rd paragraph)",
        startedAtMs: 1000,
        finishedAtMs: 1000 + overrides.totalMs,
        firstWordsMs: overrides.firstWordsMs ?? 1000,
        wireEvents: [],
        traceEvents: [],
        noteSummary: "—",
        checkCounts: null,
        errors,
      });
      return {
        repeat: overrides.repeat,
        arm: overrides.arm,
        lang: "en",
        kind: overrides.kind,
        label: profile.label,
        prompt: "Summarise this folder.",
        failed,
        firstWordsMs: failed ? null : (overrides.firstWordsMs ?? 1000),
        onScreenMs: failed ? null : overrides.totalMs,
        totalMs: failed ? null : overrides.totalMs,
        modelTurns: 2,
        ourToolsCount: 0,
        ourToolsByName: {},
        ourHandlingMs: 0,
        ...(!failed && overrides.kind === "summary"
          ? {
              summaryScore: {
                factsMatched: overrides.passed === false ? 4 : 12,
                factsTotal: 12,
                matchedFactIds: [],
                missedFactIds: [],
                openedCount: 12,
                openedTotal: 12,
                openedDocuments: [],
                passed: overrides.passed !== false,
              },
            }
          : {}),
        reply: failed ? "the file or media data is empty, corrupted, or malformed" : "summary",
        noteText: null,
        profile,
        errors,
      };
    };

    const results: EverydayRunResult[] = [
      // Standalone summary: R1 ok (10s), R2 failed fast (2s), R3 ok (20s) -> median MUST be 15s, NOT 10s.
      makeRow({
        repeat: 1,
        arm: "standalone",
        kind: "summary",
        firstWordsMs: 2000,
        totalMs: 10000,
      }),
      makeRow({
        repeat: 2,
        arm: "standalone",
        kind: "summary",
        firstWordsMs: 500,
        totalMs: 2000,
        errors: ["program error (error): the file or media data is empty, corrupted, or malformed"],
      }),
      makeRow({
        repeat: 3,
        arm: "standalone",
        kind: "summary",
        firstWordsMs: 4000,
        totalMs: 20000,
      }),
      // Note summary: both repeats failed -> median must be null and score "failed".
      makeRow({
        repeat: 1,
        arm: "note",
        kind: "summary",
        totalMs: 3000,
        errors: ["program error: upstream 503"],
      }),
      makeRow({
        repeat: 2,
        arm: "note",
        kind: "summary",
        totalMs: 4000,
        errors: ["program error: upstream 503"],
      }),
    ];

    const medians = summarizeEverydayMedians(results);
    const aloneMed = medians.find((m) => m.arm === "standalone" && m.kind === "summary");
    expect(aloneMed).toMatchObject({
      totalCount: 3,
      succeededCount: 2,
      failedCount: 1,
      passedCount: 2,
      firstWordsMs: 3000,
      onScreenMs: 15000,
      totalMs: 15000,
    });

    const noteMed = medians.find((m) => m.arm === "note" && m.kind === "summary");
    expect(noteMed).toMatchObject({
      totalCount: 2,
      succeededCount: 0,
      failedCount: 2,
      passedCount: 0,
      firstWordsMs: null,
      onScreenMs: null,
      totalMs: null,
    });

    const report: EverydayReport = {
      program: "antigravity",
      title: "Antigravity",
      host: "source",
      dryRun: true,
      conversationFiles: true,
      standaloneSupported: true,
      mode: null,
      model: null,
      repeats: 3,
      langs: ["en"],
      startedAt: "2026-12-20T00:00:00.000Z",
      finishedAt: "2026-12-20T00:01:00.000Z",
      results,
    };
    const md = renderEverydayMarkdown(report);

    // Failed row kept in ## Summary, marked "failed", times shown as "—", program message in Errors.
    expect(md).toContain(
      "| R2 | Alone | EN | 2: Summary (12-doc Folder) | failed | — | — | — | 2 | 0 | program error (error): the file or media data is empty, corrupted, or malformed |",
    );
    // Failed row kept in ## Summary scores, marked "failed" (not "0 / 12").
    expect(md).toContain("| R2 | Alone | EN | failed | — | — |");
    expect(md).not.toContain("0 / 12");
    // Summary medians table keeps both groups, excludes failed R2 from Alone median (15.00s, not 10.00s).
    expect(md).toContain("## Summary medians (successful runs)");
    expect(md).toContain(
      "| Alone | EN | 2: Summary (12-doc Folder) | 2/3 ok (1 failed) | 2/2 passed | 3.00 | 15.00 | 15.00 | 2 | 0 |",
    );
    expect(md).toContain(
      "| Note | EN | 2: Summary (12-doc Folder) | 0/2 ok (2 failed) | failed | — | — | — | — | — |",
    );
  });
});
