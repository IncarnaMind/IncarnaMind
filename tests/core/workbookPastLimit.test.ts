import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import { howToJudge } from "../../src/core/agents/ownCheck";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { WHOLE_TABLE_LIMITS, workbookToWholeTable } from "../../src/core/analysis/wholeFile";
import { claimPrompt } from "../../src/core/answers/checks/prompt";
import { withPassageNotes } from "../../src/core/answers/prompt";
import { notReadLineOfParts, notReadSummary } from "../../src/core/documents/notRead";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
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
    expect((twoHundred ?? "").length).toBeLessThan(140);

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
    const outside = howToJudge(null, true);
    expect(withPartial).toContain("speaking for a whole");
    expect(withoutPartial).not.toContain("speaking for a whole");
    expect(outside).toContain("whole-file claims");
    expect(outside).toContain("notRead");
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

  test("updated rows-cut strings read cleanly in English and Simplified Chinese", () => {
    expect(translate("en", "claim.reason.rows-cut", { detail: "Sales.xlsx" })).toBe(
      "Not checked: “Sales.xlsx” has rows or sheets that weren’t read.",
    );
    expect(translate("zh-CN", "claim.reason.rows-cut", { detail: "Sales.xlsx" })).toBe(
      "未核对：“Sales.xlsx”中有部分行或工作表未读取。",
    );
  });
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
    const { core, dataDir } = await startAgentsCore(checkingModel({}, []), {
      analysisRuntime: runtime,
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
      const spans = claimSpans(readMind(noteClient));
      expect(spans[0]?.check).toMatchObject({
        state: "not-checked",
        reason: "rows-cut",
        detail: csvDoc.name,
      });
    } finally {
      await core.close();
    }

    // Built-in check: even if model also cites a Passage, a Supported verdict whose run_analysis
    // was cut is downgraded to not-checked (rows-cut).
    const checkDir = await createTempDataFolder();
    let seenPrompt = "";
    let seenRunText = "";
    const model = scriptedModel((call) => {
      if (!seenPrompt) seenPrompt = call.prompt;
      const searches = call.results.filter((r) => r.tool === "search_documents");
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
      expect(seenPrompt).toContain("Read in part:");
      expect(seenPrompt).toContain(csvDoc.name);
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
});
