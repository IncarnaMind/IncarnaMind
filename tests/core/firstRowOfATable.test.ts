/**
 * The first row of a file's table that marks no headings (#3318): "Client | Fernway Ltd" over
 * "Fee | £4,000" is shaped as "Item | Amount" is, so the User's AI is given the row to tell which it
 * is; the rows below are asked about by their own cells, the first row beside them.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { AgentCheckFrame } from "../../src/core/agents/access/checkTypes";
import { createElement } from "../../src/core/answers/blocks";
import { documentBlocks } from "../../src/core/answers/checks/documentBlocks";
import { rowGivenWith } from "../../src/core/answers/checks/fileTableFrame";
import { rowKeyOf } from "../../src/core/answers/checks/rowResults";
import { everySentence, markedSentences } from "../../src/core/answers/checks/sentences";
import { tableClaim, tableNode } from "../../src/core/answers/checks/verifyTables";
import { MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import type { PagePart } from "../../src/core/documents/extract";
import { readMindCheck } from "../../src/shared/mindCheck";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { called, citeOf, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { buildPdf } from "../helpers/pdf";
import { plainDeck } from "../helpers/pptx";
import { paragraph, table, wordFile } from "../helpers/word";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const LETTER = "The client is Fernway Ltd. 客户是蓝湾科技有限公司。";
const RULE = "A frame's `firstRow`";

const files = {
  "Terms.pptx": (rows: string[][]) => plainDeck([{ title: "Terms", table: rows }]),
  "Terms.docx": (rows: string[][]) => wordFile({ body: paragraph("Terms") + table(rows) }),
  "Terms.pdf": (rows: string[][]) =>
    buildPdf([
      {
        lines: ["Terms agreed for the year"],
        placed: rows.flatMap((cells, at) =>
          cells.map((text, column) => ({ text, x: [72, 300][column] ?? 72, y: 700 - 14 * at })),
        ),
      },
    ]),
};

/** Checks the file; the lines the AI was given, its rules, and the rows left out as saying nothing. */
async function checked(name: keyof typeof files, rows: string[][]) {
  const given: { text: string; frame: Partial<AgentCheckFrame> }[] = [];
  let rules = "";
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given & {
      how?: string;
      frames?: AgentCheckFrame[];
    };
    rules += drawn.how ?? "";
    while (drawn.task && drawn.sentences?.length) {
      const cite = drawn.passages
        ?.map(({ text }) => citeOf(text, "The client is Fernway Ltd."))
        .find(Boolean);
      const results = drawn.sentences.map((sentence) => {
        const { id: _, ...frame } = drawn.frames?.find(
          ({ id }) => id === (sentence as { frame?: number }).frame,
        ) ?? { id: 0 };
        given.push({ text: sentence.text, frame });
        return cite && sentence.text === "Client — Fernway Ltd"
          ? { n: sentence.n, verdict: "supported", cites: [cite] }
          : { n: sentence.n, verdict: "nothing to check" };
      });
      drawn = (await called(agent, "report_check", { mindId, task: drawn.task, results })).given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const path = join(sources, name);
  await writeFile(path, files[name](rows));
  const added = await addAndProcess(core, [
    await writeSourceFile(sources, "Letter.md", `${LETTER}\n`),
    path,
  ]);
  const folder = await core.createLibraryGroup({ name: "Terms", description: "" });
  for (const { id } of added) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  let ended = 0;
  core.on("agents.ownCheck", () => ended++);
  const item = { kind: "file", documentId: added.at(-1)?.id ?? "" } as const;
  await core.checkItem({ item });
  await expect.poll(() => ended, { timeout: 30_000 }).toBe(1);
  const { blocks, doc } = await connectToFileCheck(core, item.documentId);
  const left = readMindCheck(doc.getMap(MIND_SETTINGS_FIELD))?.skipped ?? [];
  const leftOut = everySentence(blocks, { headings: true })
    .filter(({ element }) => left.includes(rowKeyOf(element) ?? ""))
    .map(({ text }) => text);
  const marked = markedSentences(blocks).map(({ check }) => `${check.text}: ${check.state}`);
  return { given, rules, leftOut, marked };
}

// protects=the first row of a file's table that marks no headings is asked about, with the row beside every row of its table and the rule for both readings (#3318); fails_when="Client | Fernway Ltd" passes unread with nobody told, a heading row stops heading the rows below, or a row found to say nothing is asked about again
describe.each(Object.keys(files) as (keyof typeof files)[])("the first row in %s", (name) => {
  test.each([
    ["a row that says something", ["Client", "Fernway Ltd"], ["Fee", "£4,000"], ["Rent", "£900"]],
    ["一行有内容的", ["客户", "蓝湾科技有限公司"], ["费用", "4,000元"], ["房租", "900元"]],
    ["a heading row", ["Item", "Amount"], ["Fee", "£4,000"], ["Rent", "£900"]],
    ["一行表头", ["项目", "金额"], ["费用", "4,000元"], ["房租", "900元"]],
  ])("%s", async (_, first, second, third) => {
    const { given, rules, leftOut, marked } = await checked(name, [first, second, third]);
    const rows = given.filter(({ frame }) => frame.firstRow !== undefined);
    expect(rows.map(({ text }) => text)).toEqual([
      `${first[0]} — ${first[1]}`,
      `${second[0]} — ${second[1]}`,
      `${third[0]} — ${third[1]}`,
    ]);
    expect(new Set(rows.map(({ frame }) => frame.firstRow))).toEqual(
      new Set([`| ${first[0]} | ${first[1]} |`]),
    );
    expect(rules).toContain(RULE);
    const says = first[1] === "Fernway Ltd";
    expect(marked).toEqual(says ? ["Client: supported"] : []);
    expect(leftOut).toEqual([...(says ? [] : first), ...second, ...third]);
  });
});

const PERIODS = [
  ["", "2023", "2024"],
  ["North", "1,200", "1,500"],
  ["South", "660", "900"],
];

test("a first row that leaves the corner blank names the columns, and isn't asked about", async () => {
  const { given, rules } = await checked("Terms.pptx", PERIODS);
  expect(given.map(({ text }) => text)).toEqual([
    "Terms",
    "North — 2023: 1,200; 2024: 1,500",
    "South — 2023: 660; 2024: 900",
  ]);
  expect(rules).not.toContain(RULE);
});

test("a row with a blank cell is asked about with its line whole, which shows what stands where", async () => {
  const { given } = await checked("Terms.pptx", [
    ["Berth", "2023", "2024"],
    ["North", "1,200", "1,500"],
    ["South", "", "900"],
  ]);
  const rows = given.filter(({ frame }) => frame.firstRow === "| Berth | 2023 | 2024 |");
  expect(rows.map(({ text, frame }) => [text, frame.rowLine])).toEqual([
    ["Berth — 2023; 2024", undefined],
    ["North — 1,200; 1,500", undefined],
    ["South — 900", "| South |  | 900 |"],
  ]);
});

const rowsOf = (node: ReturnType<typeof tableNode>) => {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  blocks.insert(0, [createElement(node)]);
  return everySentence(blocks, { headings: true }).flatMap((sentence) => {
    const claim = tableClaim(sentence);
    return claim && claim !== "not-a-claim"
      ? [{ ...claim, given: rowGivenWith(sentence.element) }]
      : [];
  });
};

// protects=a deck or a PDF checked before keeps the results of its rows once it is read again; fails_when=a row below the first is said, placed or given otherwise than when the first row was taken for headings
test("the rows below read as they did when the first row was taken for headings", () => {
  const grid = {
    headings: ["Berth", "Boats", "Fee (£)"],
    rows: [
      { cells: ["North quay", "42", "1,260"], section: false },
      { cells: ["South quay", "", "830"], section: false },
    ],
    numeric: [false, true, true],
  };
  const [first, ...below] = rowsOf(tableNode(grid));
  expect(first?.claim).toBe("Berth — Boats; Fee (£)");
  expect(below.map(({ claim, asked }) => [claim, asked])).toEqual([
    ["North quay — Boats: 42; Fee (£): 1,260", "North quay — 42; 1,260"],
    ["South quay — Fee (£): 830", "South quay — 830"],
  ]);
  const headed = tableNode(grid, true);
  const [heading] = headed.content ?? [];
  delete heading?.attrs;
  expect(below.map(({ asked: _, ...known }) => known)).toEqual(rowsOf(headed));
});

// protects=a table that goes on over the page has its first row asked about once; fails_when=the headings it is given from the page before are asked about again
test("a table over the page carries its first row on, and doesn't ask about it again", () => {
  const page = (number: number) => ({ page: number, text: "", kind: "page" as const, label: null });
  const grid = (headings: string[], cells: string[]): PagePart => ({
    kind: "table",
    grid: { headings, rows: [{ cells, section: false }], numeric: [false, true] },
  });
  const running: PagePart = { kind: "text", text: "Annual report and accounts" };
  const blocks = documentBlocks(
    [page(1), page(2)],
    new Map([
      [1, [grid(["Item", "Amount"], ["Fee", "4,000"])]],
      [2, [running, grid(["", ""], ["Rent", "900"])]],
    ]),
    [],
  );
  const tables = blocks.filter(({ node }) => node.type === "table");
  expect(tables.map(({ node }) => rowsOf(node).map(({ claim }) => claim))).toEqual([
    ["Item — Amount", "Fee — Amount: 4,000"],
    ["Rent — Amount: 900"],
  ]);
  expect(tables.map(({ node }) => rowsOf(node).at(-1)?.asked)).toEqual([
    "Fee — 4,000",
    "Rent — 900",
  ]);
  expect(tables.map(({ pages }) => pages)).toEqual([
    [1, 1],
    [2, 2],
  ]);
});
