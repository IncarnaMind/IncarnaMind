/**
 * Which row `run_analysis` takes for a whole sheet's headings (#3963): the row under a title only
 * when that is clear, otherwise the first row, so no row of figures is lost to a title. Each case
 * in English and Chinese, read through `run_analysis` itself, with the rows it reads counted and
 * a column summed.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import type { AnalysisJob } from "../../src/shared/analysis";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { structured } from "../helpers/handedFiles";
import { xlsxOf } from "../helpers/office";

interface Case {
  name: string;
  rows: (string | number)[][];
  columns: string[];
  count: number;
  /** The column summed, and its sum; null for a sheet of words. */
  sum: [number, number] | null;
}

const CASES: Case[] = [
  {
    name: "years over a blank corner",
    rows: [
      ["", 2025],
      ["Revenue", 1000],
      ["Costs", 400],
      ["Profit", 600],
    ],
    columns: ["A", "2025"],
    count: 3,
    sum: [1, 2000],
  },
  {
    name: "a heading with one cell filled",
    rows: [
      ["Region", ""],
      ["North", 412],
      ["South", 300],
    ],
    columns: ["Region", "B"],
    count: 2,
    sum: [1, 712],
  },
  {
    name: "a heading that names only its first column",
    rows: [
      ["Region", "", ""],
      ["North", 5, 6],
      ["South", 7, 8],
    ],
    columns: ["Region", "B", "C"],
    count: 2,
    sum: [1, 12],
  },
  {
    name: "a one-word heading over months",
    rows: [["Amount"], ["Jan", 100], ["Feb", 200], ["Mar", 300]],
    columns: ["Amount", "B"],
    count: 3,
    sum: [1, 600],
  },
  {
    name: "a title over headings of words",
    rows: [["Harbour fares"], ["Item", "Q1", "Q2"], ["Fares", 1250, 750], ["Fees", 125, 75]],
    columns: ["Item", "Q1", "Q2"],
    count: 2,
    sum: [1, 1375],
  },
  {
    name: "a title over years",
    rows: [["Sales by region"], ["Region", 2024, 2025], ["North", 412, 500], ["South", 300, 350]],
    columns: ["Region", "2024", "2025"],
    count: 2,
    sum: [2, 850],
  },
  {
    name: "two title lines",
    rows: [["Harbour plan"], ["In GBP thousands"], ["Item", "Q1", "Q2"], ["Fares", 1250, 750]],
    columns: ["Item", "Q1", "Q2"],
    count: 1,
    sum: [2, 750],
  },
  {
    name: "a title and then a blank row",
    rows: [["Harbour plan"], [""], ["Item", "Q1"], ["Fares", 1250], ["Fees", 125]],
    columns: ["Item", "Q1"],
    count: 2,
    sum: [1, 1375],
  },
  {
    name: "a title over a list with no headings",
    rows: [["Fruit"], ["Apples", "Red"], ["Pears", "Green"]],
    columns: ["Fruit", "B"],
    count: 2,
    sum: null,
  },
  {
    name: "one column",
    rows: [["Names"], ["Alice"], ["Bob"]],
    columns: ["Names"],
    count: 2,
    sum: null,
  },
];

const ZH: Record<string, string> = {
  Revenue: "收入",
  Costs: "成本",
  Profit: "利润",
  Region: "地区",
  North: "华北",
  South: "华南",
  "Harbour fares": "港口票款",
  Item: "项目",
  Q1: "一季度",
  Q2: "二季度",
  Fares: "票款",
  Fees: "费用",
  "Sales by region": "各地区销售额",
  "Harbour plan": "港口计划",
  "In GBP thousands": "单位：千英镑",
  Fruit: "水果",
  Apples: "苹果",
  Red: "红",
  Pears: "梨",
  Green: "绿",
  Names: "姓名",
  Amount: "金额",
  Jan: "一月",
  Feb: "二月",
  Mar: "三月",
  Alice: "张三",
  Bob: "李四",
};
const zh = (value: string) => ZH[value] ?? value;

const BOOKS = CASES.flatMap((each, index) => [
  { ...each, file: `case ${index + 1} en`, language: "en" },
  {
    ...each,
    file: `case ${index + 1} zh`,
    language: "zh-CN",
    rows: each.rows.map((row) => row.map((cell) => (typeof cell === "string" ? zh(cell) : cell))),
    columns: each.columns.map(zh),
  },
]);

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

describe("a whole sheet's headings in run_analysis", { timeout: 180_000 }, () => {
  test("come from under a title only when it is clear, and no row of figures is lost", async () => {
    const jobs: AnalysisJob[] = [];
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        jobs.push(job);
        return { output: { results: [] } };
      },
    });
    const { core } = await startAgentsCore(checkingModel({}), { analysisRuntime: runtime });
    const sources = await createSourceFolder();
    const documents = await addAndProcess(
      core,
      await Promise.all(
        BOOKS.map((book) =>
          writeSourceFile(
            sources,
            `${book.file}.xlsx`,
            xlsxOf([{ name: "Sheet1", rows: book.rows }]),
          ),
        ),
      ),
    );
    const folder = await core.createLibraryGroup({ name: "Sheets", description: "" });
    for (const each of documents) if (each) await core.assignDocumentGroup(each.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Agent",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const read = structured<{
      documents: { document: string; passages: { passageId: string }[] }[];
    }>(await agent.callTool({ name: "read_passages", arguments: { folderId: folder.id } }));

    for (const book of BOOKS) {
      const label = `${book.name} (${book.language})`;
      const passageId = read.documents.find((each) => each.document === book.file)?.passages[0]
        ?.passageId;
      expect(passageId, label).toBeDefined();
      await agent.callTool({
        name: "run_analysis",
        arguments: {
          title: "Sheet",
          inputs: [{ name: "sheet", passageId }],
          code: 'result("n", len(inputs["sheet"]))',
        },
      });
      const input = jobs.at(-1)?.inputs[0];
      if (input?.kind !== "table") throw new Error(`${label}: no table was read.`);
      expect.soft(input.columns, label).toEqual(book.columns);
      expect.soft(input.rows.length, label).toBe(book.count);
      if (book.sum) {
        const [column, sum] = book.sum;
        const total = input.rows.reduce((all, row) => all + Number(row[column] ?? 0), 0);
        expect.soft(total, label).toBe(sum);
      }
    }
    core.close();
  });
});
