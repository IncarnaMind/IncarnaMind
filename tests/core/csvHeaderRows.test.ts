/**
 * A CSV's first row is its header, always (#3963): the workbook rule that skips title rows above
 * a sheet's headings never drops a CSV's first data row, in `run_analysis`, in a Check of a total
 * over a CSV, or in a table quote's cells.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { readRange, sheetRows, WHOLE } from "../../src/core/analysis/ranges";
import { WHOLE_TABLE_LIMITS, workbookToWholeTable } from "../../src/core/analysis/wholeFile";
import { quoteCells } from "../../src/core/answers/quoteCells";
import { extractCsv } from "../../src/core/documents/formats/csv";
import { ANALYSIS_TOOLS } from "../../src/core/tools";
import type { AnalysisJob } from "../../src/shared/analysis";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, isCheckRun } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { structured } from "../helpers/handedFiles";
import { scriptedModel, scriptedModels } from "../helpers/models";

interface CsvCase {
  label: string;
  name: string;
  query: string;
  contents: string;
  columns: string[];
  rowCount: number;
  total: number;
  firstRow?: (string | number | null)[];
}

const ONE_NAMED_COLUMN: CsvCase = {
  label: "first row names one column only",
  name: "one-named-column.csv",
  query: "Alpha",
  contents: "Item,,\nAlpha,2024,2025\nBeta,200,300\n",
  columns: ["Item", "B", "C"],
  rowCount: 2,
  total: 2325,
  firstRow: ["Alpha", 2024, 2025],
};

const CSV_CASES: readonly CsvCase[] = [
  ONE_NAMED_COLUMN,
  {
    label: "a quoted note over lines that hold another delimiter",
    name: "quoted-lines.csv",
    query: "泊位",
    contents: 'Item,Note,Amount\n泊位,"open; daily\nshut; Sunday\nfree; May",120\nBerth,none,180\n',
    columns: ["Item", "Note", "Amount"],
    rowCount: 2,
    total: 300,
  },
  {
    label: "years in a row after a blank line",
    name: "years-below.csv",
    query: "North",
    contents: "Item,Left,Right\nNorth,2025,2026\n\nSouth,2027,2028\nOther,10,20\n",
    columns: ["Item", "Left", "Right"],
    rowCount: 3,
    total: 4074,
  },
  {
    label: "first row has every name",
    name: "all-named.csv",
    query: "Harbour",
    contents: "Item,Q1,Q2\nHarbour,100,250\nPier,150,350\n",
    columns: ["Item", "Q1", "Q2"],
    rowCount: 2,
    total: 600,
  },
  {
    label: "a blank first line",
    name: "blank-first-line.csv",
    query: "Quay",
    contents: "\nItem,Amount\nQuay,120\nBerth,180\n",
    columns: ["Item", "Amount"],
    rowCount: 2,
    total: 300,
  },
  {
    label: "a byte-order mark",
    name: "bom.csv",
    query: "Wharf",
    contents: "\uFEFFItem,Amount\nWharf,40\nJetty,60\n",
    columns: ["Item", "Amount"],
    rowCount: 2,
    total: 100,
  },
  {
    label: "tab-separated data",
    name: "tab-separated.csv",
    query: "Cargo",
    contents: "Item\t\t\nCargo\t2024\t2025\nBulk\t200\t300\n",
    columns: ["Item", "B", "C"],
    rowCount: 2,
    total: 2325,
  },
  {
    label: "a CSV with a single column",
    name: "single-column.csv",
    query: "Amount",
    contents: "Amount\n10\n25\n40\n",
    columns: ["Amount"],
    rowCount: 3,
    total: 75,
  },
  {
    label: "quoted names with commas",
    name: "quoted-commas.csv",
    query: "Bolt",
    contents: '"Item, name","Amount, USD"\n"Bolt, 6mm",125\n"Nut, 6mm",75\n',
    columns: ["Item, name", "Amount, USD"],
    rowCount: 2,
    total: 200,
  },
  {
    label: "a header row followed by a row of the same words",
    name: "repeated-header.csv",
    query: "Fender",
    contents: "Item,Amount\nItem,Amount\nFender,100\nMooring,200\n",
    columns: ["Item", "Amount"],
    rowCount: 3,
    total: 300,
    firstRow: ["Item", "Amount"],
  },
];

function sumLastColumn(job: AnalysisJob): { rows: number; total: number } {
  const input = job.inputs[0];
  if (input?.kind !== "table") throw new Error("Expected a table input.");
  const last = input.columns.length - 1;
  const total = input.rows.reduce(
    (sum, row) => sum + (typeof row[last] === "number" ? row[last] : 0),
    0,
  );
  return { rows: input.rows.length, total };
}

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

describe("a CSV's first row is its header, always (#3963)", { timeout: 120_000 }, () => {
  // protects=every CSV shape keeps all data rows and its exact total when a connected AI runs run_analysis over the whole file (#3963); fails_when=the workbook title-row rule drops a CSV's first data row or changes its total
  test("run_analysis as a connected AI calls it keeps every data row across all CSV shapes", async () => {
    const jobs: AnalysisJob[] = [];
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        jobs.push(job);
        const { rows, total } = sumLastColumn(job);
        return {
          output: {
            results: [
              { kind: "figure", name: "rows", label: "Rows", unit: null, value: rows },
              { kind: "figure", name: "total", label: "Total", unit: null, value: total },
            ],
          },
        };
      },
    });
    const { core } = await startAgentsCore(checkingModel({}), { analysisRuntime: runtime });
    const sources = await createSourceFolder();
    const documents = await addAndProcess(
      core,
      await Promise.all(
        CSV_CASES.map((each) => writeSourceFile(sources, each.name, each.contents)),
      ),
    );
    const folder = await core.createLibraryGroup({ name: "CSVs", description: "" });
    for (const each of documents) if (each) await core.assignDocumentGroup(each.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Agent",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    for (const each of CSV_CASES) {
      const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: each.query } }),
      );
      const passage = passages.find((hit) => `${hit.document}.csv` === each.name);
      if (!passage) throw new Error(`No Passage of ${each.name}.`);
      await agent.callTool({
        name: "run_analysis",
        arguments: {
          title: each.label,
          inputs: [{ name: "data", passageId: passage.passageId }],
          code: 'result("total", inputs["data"].iloc[:, -1].sum())',
        },
      });
      const job = jobs.at(-1);
      if (!job) throw new Error(`No job recorded for ${each.name}.`);
      const input = job.inputs[0];
      expect(input?.kind === "table" ? input.columns : null, each.label).toEqual(each.columns);
      const { rows, total } = sumLastColumn(job);
      expect(rows, `${each.label}: row count`).toBe(each.rowCount);
      expect(total, `${each.label}: total`).toBe(each.total);
      if (each.firstRow) {
        expect(input?.kind === "table" ? input.rows[0] : null, each.label).toEqual(each.firstRow);
      }
    }
    core.close();
  });

  // protects=a Check of a sentence stating the total of a one-named-column CSV sees every data row and its exact total (#3963); fails_when=the first data row is treated as the header and omitted from the Check's analysis
  test("a Check of a sentence stating the total keeps row 2 of a one-named-column CSV", async () => {
    const claim = "Column C totals 2,325 across the 2 rows.";
    const code = 'result("total", inputs["data"]["C"].sum())';
    let observed: { rows: number; total: number } | null = null;
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        observed = sumLastColumn(job);
        return {
          output: {
            results: [
              { kind: "figure", name: "rows", label: "Rows", unit: null, value: observed.rows },
              { kind: "figure", name: "total", label: "Total", unit: null, value: observed.total },
            ],
          },
        };
      },
    });
    const model = scriptedModel(
      (call) => {
        if (!isCheckRun(call)) return { text: "" };
        const searches = call.results.filter((result) => result.tool === "search_documents");
        if (searches.length === 0)
          return { calls: [{ tool: "search_documents", input: { query: "Alpha Beta" } }] };
        const ran = call.results.filter((result) => result.tool === ANALYSIS_TOOLS.run);
        if (ran.length === 0) {
          const [passage] = searches.flatMap((each) => shownPassages(each.text));
          return {
            calls: [
              {
                tool: ANALYSIS_TOOLS.run,
                input: {
                  title: "Column C total",
                  inputs: [{ name: "data", passage: passage?.id }],
                  code,
                },
              },
            ],
          };
        }
        const ok = observed?.rows === 2 && observed?.total === 2325;
        return {
          text: ok
            ? "Verdict: supported\nExplanation: The CSV has 2 rows totalling 2,325 in column C.\nEvidence: []"
            : `Verdict: contradicted\nExplanation: The CSV gave ${observed?.rows} row(s) totalling ${observed?.total}.\nEvidence: []`,
        };
      },
      { generate: () => ({ text: "{}" }) },
    );

    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
      analysisRuntime: runtime,
    });
    const saved = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-haiku-5-5",
    });
    if (saved.service) await core.allowDataFlow("checks", saved.service.id);
    const sources = await createSourceFolder();
    await addAndProcess(core, [
      await writeSourceFile(sources, ONE_NAMED_COLUMN.name, ONE_NAMED_COLUMN.contents),
    ]);
    const result = await core.checkClaim({ claim });
    core.close();

    expect(observed).toEqual({ rows: 2, total: 2325 });
    expect(result.verdict).toBe("supported");
    if (result.verdict !== "supported") return;
    expect(result.evidence).toMatchObject({
      documentName: "one-named-column",
      location: { kind: "rows", from: 1, to: 3 },
      check: "found",
    });
    expect(result.parts?.[0]?.working?.rows[0]).toMatchObject({ count: 2 });
  });

  test("tab-separated .tsv payload, whole-file CSV path, and quoteCells keep row 2 as data", () => {
    const tsv = new TextEncoder().encode("Item\t\t\nAlpha\t2024\t2025\nBeta\t200\t300\n");
    const { units, workbook } = extractCsv(tsv);
    const read = readRange(sheetRows(units, null), WHOLE);
    expect(read?.columns).toEqual(["Item", "B", "C"]);
    expect(read?.rows).toEqual([
      ["Alpha", 2024, 2025],
      ["Beta", 200, 300],
    ]);
    const whole = workbookToWholeTable(workbook, false);
    const sheet = whole.sheets[0];
    if (!sheet) throw new Error("Expected a whole-file CSV sheet.");
    const wholeRows = new Map(sheet.rowNumbers.map((row, index) => [row, sheet.rows[index] ?? []]));
    const wholeRead = readRange(wholeRows, WHOLE, WHOLE_TABLE_LIMITS, sheet.cut, false);
    expect(wholeRead?.columns).toEqual(["Item", "B", "C"]);
    expect(wholeRead?.rows).toEqual([
      ["Alpha", 2024, 2025],
      ["Beta", 200, 300],
    ]);
    expect(quoteCells("Alpha\t2024\t2025", units)).toEqual([
      { name: "Item", value: "Alpha" },
      { name: null, value: "2024" },
      { name: null, value: "2025" },
    ]);
  });
});
