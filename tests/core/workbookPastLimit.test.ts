import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import { howToJudge } from "../../src/core/agents/ownCheck";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { readRange, WHOLE } from "../../src/core/analysis/ranges";
import {
  WHOLE_TABLE_LIMITS,
  wholeSheetRows,
  workbookToWholeTable,
} from "../../src/core/analysis/wholeFile";
import { claimPrompt } from "../../src/core/answers/checks/prompt";
import { withPassageNotes } from "../../src/core/answers/prompt";
import { extractCsv } from "../../src/core/documents/formats/csv";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { notReadLineOfParts, notReadSummary } from "../../src/core/documents/notRead";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { unreadPartsCounts } from "../../src/shared/unreadFiles";
import { buildAgentShim, connectModernAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { xlsxOf } from "../helpers/office";

function makeSheetRows(tag: string, dataRows: number): (string | number)[][] {
  const rows: (string | number)[][] = [["Item", "Amount"]];
  for (let i = 1; i <= dataRows; i++) rows.push([`${tag}-${i}`, i]);
  return rows;
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

describe("notReadLineOfParts and notReadSummary (#3962)", () => {
  test("returns null when read whole and stays one short line even with 200 unread sheets", () => {
    expect(notReadLineOfParts(null)).toBeNull();
    expect(notReadLineOfParts({ hiddenSheets: [], rowsCut: [], sheetsNotRead: [] })).toBeNull();

    const twenty = notReadLineOfParts({
      hiddenSheets: [],
      rowsCut: [{ sheet: "Region_04", from: 4998 }],
      sheetsNotRead: Array.from({ length: 16 }, (_, i) => `Region_${i + 5}`),
    });
    expect(twenty).not.toBeNull();
    expect(twenty).not.toContain("\n");
    expect(twenty).toContain("4,998");
    expect(twenty).toContain("16 other sheets");
    expect(twenty).not.toContain("Region_05");
    expect((twenty ?? "").length).toBeLessThan(140);

    const twoHundred = notReadLineOfParts({
      hiddenSheets: ["Secret_1", "Secret_2"],
      rowsCut: [{ sheet: "S4", from: 1 }],
      sheetsNotRead: Array.from({ length: 200 }, (_, i) => `Sheet_${i + 5}`),
    });
    expect(twoHundred).not.toBeNull();
    expect(twoHundred).not.toContain("\n");
    expect(twoHundred).toContain("200 other sheets");
    expect(twoHundred).toContain("2 hidden sheets");
    expect(twoHundred).toContain("200,000 rows");
    expect((twoHundred ?? "").length).toBeLessThan(180);

    // A workbook whose only unread part is a hidden sheet stays null unless includeHidden is set.
    expect(
      notReadLineOfParts({ hiddenSheets: ["Secret"], rowsCut: [], sheetsNotRead: [] }),
    ).toBeNull();
    expect(
      notReadLineOfParts({ hiddenSheets: ["Secret"], rowsCut: [], sheetsNotRead: [] }, false, {
        includeHidden: true,
      }),
    ).toBe('1 hidden sheet ("Secret") not read.');

    // At the whole-file limit, never tell the model to use run_analysis for the whole file.
    const pastWhole = notReadLineOfParts(
      { hiddenSheets: [], rowsCut: [{ sheet: "", from: 200_001 }], sheetsNotRead: [] },
      false,
      { atWholeLimit: true },
    );
    expect(pastWhole).toContain("200,000-row");
    expect(pastWhole).not.toContain("use run_analysis");

    const summary = notReadSummary([
      { name: "a.xlsx", notRead: twenty ?? "" },
      { name: "b.xlsx", notRead: twoHundred ?? "" },
      {
        name: "c.csv",
        notRead: "Rows from 20,001 not read for search; use run_analysis for the whole file.",
      },
      {
        name: "d.csv",
        notRead: "Rows from 20,001 not read for search; use run_analysis for the whole file.",
      },
    ]);
    expect(summary).toContain("and 1 more");
    expect(summary).not.toContain("d.csv");
  });

  test("withPassageNotes includes the one-line partial note for reason=parts alongside whole unread files", () => {
    const out = withPassageNotes("P1 text", [
      {
        id: "1",
        name: "Big.xlsx",
        reason: "parts",
        extension: null,
        documentId: "1",
        pages: [],
        parts: {
          hiddenSheets: [],
          rowsCut: [{ sheet: "S4", from: 100 }],
          sheetsNotRead: ["S5", "S6"],
        },
      },
    ]);
    expect(out).toContain("Read in part:");
    expect(out).toContain("Big.xlsx");
    expect(out).toContain("2 other sheets");
    expect(out).not.toContain("couldn't read the text");
  });

  test("check prompts carry the whole-claim principle only when parts are unread in built-in checks, and in outside checks", () => {
    const withPartial = claimPrompt({
      claim: "The workbook has 20 sheets.",
      language: "en",
      notRead: 'Read in part: "Big.xlsx" (16 other sheets not read for search).',
    });
    const withoutPartial = claimPrompt({
      claim: "The workbook has 20 sheets.",
      language: "en",
      notRead: null,
    });
    const outside = howToJudge(null, true, false, { notRead: true });
    expect(withPartial).toContain("speaking for a whole");
    expect(withoutPartial).not.toContain("speaking for a whole");
    expect(outside).toContain("speaking for a whole");
    expect(outside).toContain("outside the run");
    expect(outside).toContain("notRead");
    // A run's report can name sheets outside the run in any check; `notRead` is named only with it (#3948).
    const allRead = howToJudge(null, true);
    expect(allRead).toContain("speaking for a whole");
    expect(allRead).toContain("outside the run");
    expect(allRead).not.toContain("notRead");
  });

  test("workbookToWholeTable caps expanded dense cells on sparse wide sheets without OOM", () => {
    const wide = workbookToWholeTable(
      {
        sheets: [
          {
            name: "Sparse",
            cells: Array.from({ length: 200 }, (_, i) => ({
              row: i + 1,
              column: 16_383,
              value: String(i + 1),
              raw: i + 1,
              numeric: true,
            })),
            merges: [],
            rowCount: 200,
            columnCount: 16_384,
            columnWidths: [],
          },
        ],
        hiddenSheets: [],
        sheetsNotRead: [],
        rowsCut: [],
        unreadable: [],
        truncated: false,
      },
      true,
    );
    expect(wide.truncated).toBe(true);
    expect(wide.cellCount).toBeLessThanOrEqual(WHOLE_TABLE_LIMITS.cells);
    expect(wide.sheets[0]?.cut).toBe(true);
    expect(wide.rowsCut[0]?.sheet).toBe("Sparse");
    expect(wide.sheets[0]?.rows.length).toBeLessThan(200);
  });

  test("updated rows-cut and CSV unread count strings read cleanly in English and Simplified Chinese", () => {
    expect(translate("en", "claim.reason.rows-cut", { detail: "Sales.xlsx" })).toBe(
      "Not checked: “Sales.xlsx” is over 200,000 rows. Split into smaller sheets or files and check again.",
    );
    expect(translate("zh-CN", "claim.reason.rows-cut", { detail: "Sales.xlsx" })).toBe(
      "未核对：“Sales.xlsx”超出了 200,000 行上限。将其拆分为更小的工作表或文件后再重新核对。",
    );
    const csvUnread = [
      {
        id: "1",
        name: "huge.csv",
        reason: "parts" as const,
        extension: ".csv",
        documentId: "1",
        pages: [],
        parts: { hiddenSheets: [], rowsCut: [{ sheet: "", from: 20_001 }], sheetsNotRead: [] },
      },
    ];
    expect(unreadPartsCounts(csvUnread, (k, p) => translate("en", k, p))).toEqual([
      "1 file has rows that weren’t read",
    ]);
    expect(unreadPartsCounts(csvUnread, (k, p) => translate("zh-CN", k, p))).toEqual([
      "1 个文件有部分行未读取",
    ]);
  });

  test("exact boundary counts: 200,000 / 200,001 CSV, 20,000 / 20,001 rows, and 20 / 21 sheets", async () => {
    const csvLines = (totalRows: number): Uint8Array => {
      const lines = new Array<string>(totalRows);
      lines[0] = "k,v";
      for (let i = 1; i < totalRows; i++) lines[i] = `r${i},${i}`;
      return new TextEncoder().encode(lines.join("\n"));
    };

    // 200,000 rows: NOT cut at whole-file limit; 200,001 rows: cut.
    const exact200k = extractCsv(csvLines(200_000), WHOLE_TABLE_LIMITS);
    expect(exact200k.workbook.truncated).toBe(false);
    expect(exact200k.workbook.rowsCut).toEqual([]);
    const exact200kWhole = workbookToWholeTable(exact200k.workbook, false);
    const exactSheet = exact200kWhole.sheets[0];
    if (!exactSheet) throw new Error("Expected sheet for exact 200k CSV.");
    expect(exactSheet.cut).toBe(false);
    const exact200kRead = readRange(
      wholeSheetRows(exactSheet),
      WHOLE,
      WHOLE_TABLE_LIMITS,
      exactSheet.cut,
    );
    expect(exact200kRead?.cut).toBe(false);
    expect(exact200kRead?.rows.length).toBe(199_999);

    const over200k = extractCsv(csvLines(200_001), WHOLE_TABLE_LIMITS);
    expect(over200k.workbook.truncated).toBe(true);
    expect(over200k.workbook.rowsCut).toEqual([{ sheet: "", from: 200_001 }]);
    const over200kWhole = workbookToWholeTable(over200k.workbook, false);
    const overSheet = over200kWhole.sheets[0];
    if (!overSheet) throw new Error("Expected sheet for 200,001 CSV.");
    expect(overSheet.cut).toBe(true);
    const over200kRead = readRange(
      wholeSheetRows(overSheet),
      WHOLE,
      WHOLE_TABLE_LIMITS,
      overSheet.cut,
    );
    expect(over200kRead?.cut).toBe(true);

    // 20,000 vs 20,001 rows at index limit (CSV and XLSX).
    const exact20kCsv = extractCsv(csvLines(20_000));
    expect(exact20kCsv.workbook.truncated).toBe(false);
    expect(exact20kCsv.workbook.rowsCut).toEqual([]);
    const over20kCsv = extractCsv(csvLines(20_001));
    expect(over20kCsv.workbook.truncated).toBe(true);
    expect(over20kCsv.workbook.rowsCut).toEqual([{ sheet: "", from: 20_001 }]);

    const exact20kXlsx = await extractXlsx(
      xlsxOf([{ name: "Data", rows: makeSheetRows("D", 19_999) }]),
    );
    expect(exact20kXlsx.workbook.truncated).toBe(false);
    expect(exact20kXlsx.workbook.rowsCut).toEqual([]);
    const over20kXlsx = await extractXlsx(
      xlsxOf([{ name: "Data", rows: makeSheetRows("D", 20_000) }]),
    );
    expect(over20kXlsx.workbook.truncated).toBe(true);
    expect(over20kXlsx.workbook.rowsCut).toEqual([{ sheet: "Data", from: 20_001 }]);

    // 20 vs 21 sheets (each 1,000 rows: 20,000 fits exactly; 21st sheet is unread).
    const makeNSheets = (n: number) =>
      xlsxOf(
        Array.from({ length: n }, (_, i) => ({
          name: `S${i + 1}`,
          rows: makeSheetRows(`S${i + 1}`, 999),
        })),
      );
    const twenty = await extractXlsx(makeNSheets(20));
    expect(twenty.workbook.truncated).toBe(false);
    expect(twenty.workbook.sheetsNotRead).toEqual([]);
    expect(twenty.workbook.rowsCut).toEqual([]);
    const twentyOne = await extractXlsx(makeNSheets(21));
    expect(twentyOne.workbook.truncated).toBe(true);
    expect(twentyOne.workbook.sheetsNotRead).toEqual(["S21"]);
  }, 60_000);
});

describe("whole-file run_analysis, notRead surfaces, and cut check guard (#3962)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test("reads sheets & single sheets & CSVs past 20,000 rows, names hidden sheets as hidden, verifies hash, drops cache on update, and exposes notRead across MCP tools", async () => {
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        const totals = job.inputs.map((input) => {
          if (input.kind !== "table") return 0;
          return input.rows.reduce((sum, row) => sum + Number(row[1] ?? 0), 0);
        });
        const total = totals.reduce((a, b) => a + b, 0);
        const rows = job.inputs.reduce(
          (sum, input) => sum + (input.kind === "table" ? input.rows.length : 0),
          0,
        );
        return {
          output: {
            results: [
              { kind: "figure", name: "total", label: "Total", unit: null, value: total },
              { kind: "figure", name: "rows", label: "Rows", unit: null, value: rows },
            ],
          },
        };
      },
    });
    // Organize on, as list_sorting's notRead is read too (#4649).
    const { core, dataDir } = await startAgentsCore(checkingModel({}, []), {
      analysisRuntime: runtime,
      backgroundTagging: true,
    });
    try {
      // 8 visible sheets × 3,000 data rows = 24,008 rows (> 20,000 index cap) + 1 hidden sheet.
      const bigXlsx = xlsxOf([
        { name: "Sheet_01", rows: makeSheetRows("S1", 3_000) },
        { name: "Sheet_02", rows: makeSheetRows("S2", 3_000) },
        { name: "Sheet_03", rows: makeSheetRows("S3", 3_000) },
        { name: "Sheet_04", rows: makeSheetRows("S4", 3_000) },
        { name: "Sheet_05", rows: makeSheetRows("S5", 3_000) },
        { name: "Sheet_06", rows: makeSheetRows("S6", 3_000) },
        { name: "Sheet_07", rows: makeSheetRows("S7", 3_000) },
        { name: "Sheet_08", rows: makeSheetRows("S8", 3_000) },
        {
          name: "Secret_Sheet",
          state: "hidden",
          rows: [
            ["Item", "Amount"],
            ["H1", 99],
          ],
        },
      ]);
      // Single sheet > 20,000 rows.
      const longSheetXlsx = xlsxOf([{ name: "Ledger", rows: makeSheetRows("L", 21_000) }]);
      const smallXlsx = xlsxOf([
        {
          name: "Only",
          rows: [
            ["Item", "Amount"],
            ["A", 10],
            ["B", 20],
          ],
        },
      ]);
      const bigCsvRows = Array.from({ length: 20_050 }, (_, i) => `Row_${i + 1},${i + 1}`);
      const bigCsv = ["Item,Amount", ...bigCsvRows].join("\n");

      const bigXlsxPath = await writeSourceFile(dataDir, "big_8sheet.xlsx", bigXlsx);
      const longSheetPath = await writeSourceFile(dataDir, "long_single.xlsx", longSheetXlsx);
      const smallXlsxPath = await writeSourceFile(dataDir, "small.xlsx", smallXlsx);
      const bigCsvPath = await writeSourceFile(dataDir, "long_20k.csv", bigCsv);

      const [bigDoc, longSheetDoc, smallDoc, csvDoc] = await addAndProcess(core, [
        bigXlsxPath,
        longSheetPath,
        smallXlsxPath,
        bigCsvPath,
      ]);
      if (!bigDoc || !longSheetDoc || !smallDoc || !csvDoc) {
        throw new Error("Expected all four test Documents to process.");
      }

      // CSV and single-sheet workbook past 20,000 rows record unread_parts.rowsCut.
      expect(csvDoc.unreadParts?.rowsCut).toEqual([{ sheet: "", from: 20_001 }]);
      expect(longSheetDoc.unreadParts?.rowsCut).toEqual([{ sheet: "Ledger", from: 20_001 }]);
      expect(bigDoc.unreadParts?.sheetsNotRead).toContain("Sheet_08");
      expect(bigDoc.unreadParts?.hiddenSheets).toEqual(["Secret_Sheet"]);
      expect(smallDoc.unreadParts).toBeNull();

      const folder = await core.createLibraryGroup({ name: "Finance", description: "" });
      await core.assignDocumentGroup(bigDoc.id, folder.id);
      await core.assignDocumentGroup(longSheetDoc.id, folder.id);
      await core.assignDocumentGroup(smallDoc.id, folder.id);
      await core.assignDocumentGroup(csvDoc.id, folder.id);

      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Agent",
        folderIds: [folder.id],
        propose: true,
      });
      const client = await connectModernAgent(launch);

      // 1. list_minds carries notRead for cut workbooks & CSV, omits for small workbook.
      const listed = structured<{
        folders: { documentList: { id: string; name: string; notRead?: string }[] }[];
      }>(await client.callTool({ name: "list_minds", arguments: {} }));
      const docs = listed.folders.flatMap((f) => f.documentList);
      expect(docs.find((d) => d.id === bigDoc.id)?.notRead).toContain("not read for search");
      expect(docs.find((d) => d.id === bigDoc.id)?.notRead).toContain("hidden sheet");
      expect(docs.find((d) => d.id === longSheetDoc.id)?.notRead).toContain("20,001");
      expect(docs.find((d) => d.id === csvDoc.id)?.notRead).toContain("20,001");
      expect(docs.find((d) => d.id === smallDoc.id)?.notRead).toBeUndefined();

      // 2. list_sorting carries notRead for cut workbook, omits for small workbook.
      const sorting = structured<{
        documents: { id: string; notRead?: string }[];
      }>(await client.callTool({ name: "list_sorting", arguments: {} }));
      expect(sorting.documents.find((d) => d.id === bigDoc.id)?.notRead).toContain(
        "not read for search",
      );
      expect(sorting.documents.find((d) => d.id === smallDoc.id)?.notRead).toBeUndefined();

      // 3. read_passages carries notRead for cut workbook, omits for small workbook.
      const readBig = structured<{ notRead?: string; passages: { passageId: string }[] }>(
        await client.callTool({
          name: "read_passages",
          arguments: { documentId: bigDoc.id },
        }),
      );
      expect(readBig.notRead).toContain("not read for search");
      const readSmall = structured<{ notRead?: string }>(
        await client.callTool({
          name: "read_passages",
          arguments: { documentId: smallDoc.id },
        }),
      );
      expect(readSmall.notRead).toBeUndefined();

      // 4. search carries notRead even on a 0-hit query for an unindexed sheet name!
      const zeroHit = structured<{ passages: unknown[]; notRead?: string }>(
        await client.callTool({
          name: "search",
          arguments: { query: "ZetaUnindexedSheetEight" },
        }),
      );
      expect(zeroHit.passages).toHaveLength(0);
      expect(zeroHit.notRead).toContain("Read in part:");
      expect(zeroHit.notRead).toContain(bigDoc.name);

      // 5. check_mind_yourself carries notRead when a Document in scope was read in part.
      const { mindId } = structured<{ mindId: string }>(
        await client.callTool({
          name: "create_mind",
          arguments: { title: "Check Note", markdown: "Sheet 8 sums to 4,501,500." },
        }),
      );
      const checkTask = structured<{ notRead?: string }>(
        await client.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        }),
      );
      expect(checkTask.notRead).toContain(bigDoc.name);

      // 6. run_analysis on Sheet_08 (past the 20k index cut) reads ALL 3,000 rows!
      const sheet8 = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Sum Sheet_08",
            inputs: [{ name: "s8", documentId: bigDoc.id, sheet: "Sheet_08" }],
            code: 'result("total", inputs["s8"]["Amount"].sum())',
          },
        }),
      );
      expect(sheet8.id).not.toBeNull();
      expect(sheet8.report).toContain("4,501,500");
      expect(sheet8.report).toContain("3,000 rows");
      expect(sheet8.report).toContain(`Workbook "${bigDoc.name}" sheets (8):`);
      expect(sheet8.report).toContain('"Sheet_08"');
      expect(sheet8.report).not.toContain("has no sheet");

      // 7. run_analysis on single sheet > 20,000 rows reads ALL 21,000 rows!
      const longRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Sum 21k sheet",
            inputs: [{ name: "l", documentId: longSheetDoc.id, sheet: "Ledger" }],
            code: 'result("rows", len(inputs["l"]))',
          },
        }),
      );
      expect(longRun.id).not.toBeNull();
      expect(longRun.report).toContain("21,000 rows");
      expect(longRun.report).toContain("220,510,500");
      expect(longRun.report).not.toContain("cut:");

      // 8. run_analysis on long CSV (> 20,000 rows) reads ALL 20,050 rows!
      const csvRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Sum long CSV",
            inputs: [{ name: "rows", documentId: csvDoc.id }],
            code: 'result("rows", len(inputs["rows"]))',
          },
        }),
      );
      expect(csvRun.id).not.toBeNull();
      expect(csvRun.report).toContain("20,050 rows");
      expect(csvRun.report).not.toContain("cut:");

      // 9. run_analysis on a hidden sheet names it as hidden, never "has no sheet", and reads it
      // once the User turns on readHiddenSheets.
      const hiddenRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Hidden sheet",
            inputs: [{ name: "h", documentId: bigDoc.id, sheet: "Secret_Sheet" }],
            code: 'result("rows", len(inputs["h"]))',
          },
        }),
      );
      expect(hiddenRun.id).toBeNull();
      expect(hiddenRun.report).toContain('hidden sheet "Secret_Sheet"');
      expect(hiddenRun.report).not.toContain("has no sheet");

      await core.readHiddenSheets(bigDoc.id, true);
      await waitForProcessing(core, [bigDoc.id]);
      const hiddenAllowed = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Hidden sheet after opt-in",
            inputs: [{ name: "h", documentId: bigDoc.id, sheet: "Secret_Sheet" }],
            code: 'result("total", inputs["h"]["Amount"].sum())',
          },
        }),
      );
      expect(hiddenAllowed.id).not.toBeNull();
      expect(hiddenAllowed.report).toContain("99");

      // 10. Modifying a file on disk without re-indexing refuses cleanly (hash verified), and
      // re-indexing drops the cached whole-table copy and reads the new content.
      const changedCsvPath = await writeSourceFile(
        dataDir,
        "changed_20k.csv",
        ["Item,Amount", ...bigCsvRows].join("\n"),
      );
      const [changedDoc] = await addAndProcess(core, [changedCsvPath]);
      if (!changedDoc) throw new Error("Expected changed CSV to process.");
      await core.assignDocumentGroup(changedDoc.id, folder.id);
      await writeFile(changedCsvPath, "Item,Amount\nMutated,999\n");
      const changedRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Changed CSV",
            inputs: [{ name: "c", documentId: changedDoc.id }],
            code: 'result("rows", len(inputs["c"]))',
          },
        }),
      );
      expect(changedRun.id).toBeNull();
      expect(changedRun.report).toContain("changed on disk");
      expect(changedRun.report).not.toContain("has no sheet");

      await addAndProcess(core, [changedCsvPath]);
      const updatedRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Updated CSV",
            inputs: [{ name: "c", documentId: changedDoc.id }],
            code: 'result("total", inputs["c"]["Amount"].sum())',
          },
        }),
      );
      expect(updatedRun.id).not.toBeNull();
      expect(updatedRun.report).toContain("999");
    } finally {
      await core.close();
    }
  }, 90_000);

  test("downgrades Supported on a cut analysis to not-checked (rows-cut) in both outside and built-in checks", async () => {
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        const rows = job.inputs.reduce(
          (sum, input) => sum + (input.kind === "table" ? input.rows.length : 0),
          0,
        );
        return {
          output: {
            results: [{ kind: "figure", name: "rows", label: "Rows", unit: null, value: rows }],
          },
        };
      },
    });
    const hugeCsv = [
      "Item,Amount",
      ...Array.from({ length: 200_050 }, (_, i) => `Alpha${i % 5},${i + 1}`),
    ].join("\n");

    // Outside check (report_check with cut run_analysis)
    const { core, dataDir } = await startAgentsCore(checkingModel({}, []), {
      analysisRuntime: runtime,
    });
    try {
      const csvPath = await writeSourceFile(dataDir, "huge_200k.csv", hugeCsv);
      const [csvDoc] = await addAndProcess(core, [csvPath]);
      if (!csvDoc) throw new Error("Expected huge CSV to process.");
      const folder = await core.createLibraryGroup({ name: "Huge", description: "" });
      await core.assignDocumentGroup(csvDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Agent",
        folderIds: [folder.id],
        propose: true,
      });
      const client = await connectModernAgent(launch);
      const { mindId } = structured<{ mindId: string }>(
        await client.callTool({
          name: "create_mind",
          arguments: {
            title: "Huge Summary",
            markdown: "The file contains 200,000 rows in total.",
          },
        }),
      );
      const task = structured<{ task: string; sentences: { n: number }[] }>(
        await client.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        }),
      );
      const run = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Count rows",
            inputs: [{ name: "d", documentId: csvDoc.id }],
            code: 'result("rows", len(inputs["d"]))',
          },
        }),
      );
      expect(run.id).not.toBeNull();
      expect(run.report).toContain("cut:");
      const reported = structured<{ marked: number; unconfirmed: number[] }>(
        await client.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: [
              {
                n: task.sentences[0]?.n ?? 1,
                verdict: "supported",
                run: run.id ?? undefined,
                explanation: "Counted 200,000 rows.",
              },
            ],
          },
        }),
      );
      expect(reported.marked).toBe(1);
      // Settled as rows-cut, not pushed into unconfirmed to loop retries.
      expect(reported.unconfirmed).toEqual([]);
      const noteClient = await connectToMind(core, mindId);
      await noteClient.settled();
      const spans = claimSpans(readMind(noteClient), null);
      expect(spans[0]?.check).toMatchObject({
        state: "not-checked",
        reason: "rows-cut",
        detail: csvDoc.name,
      });
      // Item 8: rows-cut keeps the file's version so shrinking the file re-offers the sentence.
      expect(spans[0]?.check.versions).toEqual([
        { documentId: csvDoc.id, contentHash: csvDoc.contentHash },
      ]);
      await writeFile(csvPath, "Item,Amount\nAlpha0,10\nAlpha1,20\n", "utf8");
      await addAndProcess(core, [csvPath]);
      const retask = structured<{ sentences: { text: string }[] }>(
        await client.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(retask.sentences).toHaveLength(1);
    } finally {
      await core.close();
    }

    // Built-in check: even if model also cites a Passage, a Supported verdict whose run_analysis
    // was cut is downgraded to not-checked (rows-cut); searched cut Document gets notRead on its
    // search result while a PDF check in the same Library gets +0 bytes (Item 4).
    const checkDir = await createTempDataFolder();
    let seenPrompt = "";
    const seenSearchTexts: string[] = [];
    let seenRunText = "";
    const model = scriptedModel((call) => {
      if (!seenPrompt) seenPrompt = call.prompt;
      const searches = call.results.filter((r) => r.tool === "search_documents");
      for (const s of searches) {
        if (!seenSearchTexts.includes(s.text)) seenSearchTexts.push(s.text);
      }
      const passages = searches.flatMap((s) => shownPassages(s.text));
      if (passages.length === 0) {
        return { calls: [{ tool: "search_documents", input: { query: "Item Amount Alpha0" } }] };
      }
      const ran = call.results.find((r) => r.tool === "run_analysis");
      if (!ran) {
        const passage = passages[0];
        const pid = passage?.id ?? "P1";
        const quote =
          passage?.text
            .split("\n")
            .find((line) => line.includes("Alpha0") || line.includes("Item"))
            ?.trim() ?? "Item";
        return {
          calls: [
            {
              tool: "run_analysis",
              input: {
                title: "Count",
                inputs: [{ name: "d", passage: pid }],
                code: 'result("rows", len(inputs["d"]))',
              },
            },
            {
              tool: "cite",
              input: {
                citations: [{ marker: 1, passage: pid, quote }],
              },
            },
          ],
        };
      }
      if (!seenRunText) seenRunText = ran.text;
      return {
        text: [
          "Details: 200,000 rows / 200,000 rows, same",
          "Verdict: supported",
          "Units: none",
          "Sign: none",
          "Explanation: The file has 200,000 rows [^1].",
          "Evidence: [1]",
          "Working: none",
        ].join("\n"),
      };
    });
    const builtInCore = startCore(checkDir, {
      createChatModel: scriptedModels(model).createChatModel,
      analysisRuntime: runtime,
    });
    builtInCore.on(
      "consent.requested",
      (asked) => void builtInCore.respondToConsent(asked.requestId, true),
    );
    try {
      await builtInCore.saveChatProvider({
        kind: "anthropic",
        apiKey: "test-key",
        modelId: "claude-haiku-5-5",
      });
      const csvPath = await writeSourceFile(checkDir, "huge_200k.csv", hugeCsv);
      const [csvDoc] = await addAndProcess(builtInCore, [csvPath]);
      if (!csvDoc) throw new Error("Expected huge CSV to process for built-in check.");
      const result = await builtInCore.checkClaim({
        claim: "The file contains 200,000 rows in total.",
        scope: { documentIds: [csvDoc.id], folderIds: [], tagIds: [] },
      });
      const allSearchText = seenSearchTexts.join("\n");
      expect(allSearchText).toContain("Read in part:");
      expect(allSearchText).toContain(csvDoc.name);
      expect(allSearchText).toContain("speaking for a whole");
      expect(seenRunText).toContain("cut:");
      expect(result).toMatchObject({
        verdict: "not-checked",
        reason: "rows-cut",
        detail: csvDoc.name,
      });
    } finally {
      await builtInCore.close();
    }
  }, 90_000);

  test("Item 1a/2/3/4: empty sheets in both paths, per-run uncovered sheets, unindexed sheet citation pageFrom=null, and +0 bytes on PDF check beside cut CSV", async () => {
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        const maxVal = job.inputs.reduce((best, input) => {
          if (input.kind !== "table") return best;
          for (const row of input.rows) {
            const n = Number(row[1] ?? 0);
            if (n > best) best = n;
          }
          return best;
        }, 0);
        return {
          output: {
            results: [
              { kind: "figure", name: "max_amount", label: "Max", unit: null, value: maxVal },
            ],
          },
        };
      },
    });
    const { core, dataDir } = await startAgentsCore(checkingModel({}, []), {
      analysisRuntime: runtime,
    });
    try {
      const fullXlsx = xlsxOf([
        { name: "A", rows: makeSheetRows("A", 5) },
        { name: "Empty", rows: [] },
        { name: "B", rows: makeSheetRows("B", 5) },
      ]);
      const cutXlsx = xlsxOf([
        { name: "Data", rows: makeSheetRows("D", 19_999) },
        { name: "Blank", rows: [] },
        {
          name: "Late",
          rows: [
            ["Item", "Amount"],
            ...Array.from({ length: 10 }, (_, i) => [`L-${i + 1}`, i + 1]),
            ["L-11", 50_000],
          ],
        },
      ]);
      const fullPath = await writeSourceFile(dataDir, "full.xlsx", fullXlsx);
      const cutPath = await writeSourceFile(dataDir, "cut.xlsx", cutXlsx);
      const [fullDoc, cutDoc] = await addAndProcess(core, [fullPath, cutPath]);
      if (!fullDoc || !cutDoc) throw new Error("Expected full.xlsx and cut.xlsx to process.");

      // cut.xlsx: Data fills the 20,000-row index; Late is unread.
      expect(cutDoc.unreadParts?.sheetsNotRead).toContain("Late");
      // full.xlsx: read whole; workbook facts keep Empty.
      expect(fullDoc.unreadParts).toBeNull();

      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Sheets", description: "" });
      await core.assignDocumentGroup(fullDoc.id, folder.id);
      await core.assignDocumentGroup(cutDoc.id, folder.id);
      const { launch } = await core.connectAgent({
        name: "Agent",
        folderIds: [folder.id],
        propose: true,
      });
      const client = await connectModernAgent(launch);

      // Item 2: indexed path lists all 3 sheets including Empty marked (empty).
      const fullRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Read A",
            inputs: [{ name: "a", documentId: fullDoc.id, sheet: "A" }],
            code: 'result("m", 1)',
          },
        }),
      );
      expect(fullRun.report).toContain(
        `Workbook "${fullDoc.name}" sheets (3): "A", "Empty" (empty), "B".`,
      );
      expect(fullRun.report).toContain(
        'This run read sheet "A" only; not in this run: "Empty" (empty), "B".',
      );

      // Item 1a: cut.xlsx reading Data only says plainly what was NOT in this run.
      const dataOnly = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Data max",
            inputs: [{ name: "d", documentId: cutDoc.id, sheet: "Data" }],
            code: 'result("max_amount", 19999)',
          },
        }),
      );
      expect(dataOnly.report).toContain(
        `Workbook "${cutDoc.name}" sheets (3): "Data", "Blank" (empty), "Late".`,
      );
      expect(dataOnly.report).toContain(
        'This run read sheet "Data" only; not in this run: "Blank" (empty), "Late".',
      );

      // Item 3: reading unindexed sheet Late lands evidence naming Late with pageFrom=null (never Data's page 1).
      const { mindId } = structured<{ mindId: string }>(
        await client.callTool({
          name: "create_mind",
          arguments: {
            title: "Late check",
            folderId: folder.id,
            markdown: "The largest amount on Late is 50,000.",
          },
        }),
      );
      const task = structured<{ task: string; sentences: { n: number }[] }>(
        await client.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const lateRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "Late max",
            inputs: [{ name: "l", documentId: cutDoc.id, sheet: "Late" }],
            code: 'result("max_amount", 50000)',
          },
        }),
      );
      expect(lateRun.id).not.toBeNull();
      expect(lateRun.report).toContain("50,000");

      const lateReported = structured<{ marked: number; unconfirmed: number[] }>(
        await client.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: [
              {
                n: task.sentences[0]?.n ?? 1,
                verdict: "supported",
                run: lateRun.id ?? undefined,
                explanation: "Late holds 50,000.",
              },
            ],
          },
        }),
      );
      expect(lateReported.marked).toBe(1);
      expect(lateReported.unconfirmed).toEqual([]);
      const noteClient = await connectToMind(core, mindId);
      await noteClient.settled();
      const lateSpan = claimSpans(readMind(noteClient), null)[0];
      expect(lateSpan?.check.state).toBe("supported");
      expect(lateSpan?.check.evidence?.pageFrom).toBeNull();
      expect(lateSpan?.check.evidence?.pageTo).toBeNull();
      expect(lateSpan?.check.evidence?.location).toEqual({
        kind: "rows",
        sheet: "Late",
        from: 1,
        to: 12,
      });

      // Reading Data + Late in the same run lists both read and only Blank (empty) outside.
      const bothRun = structured<{ id: string | null; report: string }>(
        await client.callTool({
          name: "run_analysis",
          arguments: {
            title: "All max",
            inputs: [
              { name: "d", documentId: cutDoc.id, sheet: "Data" },
              { name: "l", documentId: cutDoc.id, sheet: "Late" },
            ],
            code: 'result("max_amount", 50000)',
          },
        }),
      );
      expect(bothRun.report).toContain(
        'This run read sheets "Data", "Late" only; not in this run: "Blank" (empty).',
      );
    } finally {
      await core.close();
    }

    // Item 4: a cut CSV in the Library adds +0 bytes to a built-in check of an unrelated prose Document.
    const runProseCheck = async (withCutCsv: boolean) => {
      const dir = await createTempDataFolder();
      let prompt = "";
      let searchText = "";
      const model = scriptedModel((call) => {
        if (!prompt) prompt = call.prompt;
        const searches = call.results.filter((r) => r.tool === "search_documents");
        if (!searchText && searches[0]) searchText = searches[0].text;
        const passages = searches.flatMap((s) => shownPassages(s.text));
        if (passages.length === 0) {
          return { calls: [{ tool: "search_documents", input: { query: "harbour revenue 42" } }] };
        }
        if (call.results.some((r) => r.tool === "cite")) {
          return {
            text: [
              "Details: $42M / $42M, same",
              "Verdict: supported",
              "Units: same",
              "Sign: none",
              "Explanation: The harbour report states revenue was $42M [^1].",
              "Evidence: [1]",
              "Working: none",
            ].join("\n"),
          };
        }
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  {
                    marker: 1,
                    passage: passages[0]?.id ?? "P1",
                    quote: "Harbour revenue reached $42M in 2025.",
                  },
                ],
              },
            },
          ],
        };
      });
      const builtIn = startCore(dir, {
        createChatModel: scriptedModels(model).createChatModel,
      });
      builtIn.on(
        "consent.requested",
        (asked) => void builtIn.respondToConsent(asked.requestId, true),
      );
      try {
        await builtIn.saveChatProvider({
          kind: "anthropic",
          apiKey: "test-key",
          modelId: "claude-haiku-5-5",
        });
        const files = [
          await writeSourceFile(dir, "harbour.md", "Harbour revenue reached $42M in 2025."),
        ];
        if (withCutCsv) {
          const lines = [
            "Code,Qty",
            ...Array.from({ length: 20_500 }, (_, i) => `sku${50_000 + i},${700_000 + i}`),
          ];
          files.push(await writeSourceFile(dir, "big.csv", lines.join("\n")));
        }
        await addAndProcess(builtIn, files);
        const res = await builtIn.checkClaim({
          claim: "Harbour revenue reached $42M in 2025.",
        });
        expect(res.verdict).toBe("supported");
        return { prompt, searchText };
      } finally {
        await builtIn.close();
      }
    };
    const withoutCsv = await runProseCheck(false);
    const withCsv = await runProseCheck(true);
    expect(withCsv.prompt).toBe(withoutCsv.prompt);
    expect(withCsv.searchText).toBe(withoutCsv.searchText);
    expect(withCsv.searchText).not.toContain("Read in part:");
    expect(withCsv.searchText).not.toContain("speaking for a whole");
  }, 90_000);
});
