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
import { sectionsRead } from "../../src/core/answers/checks/figureOccurrences";
import { fileLineContext, rowGivenWith } from "../../src/core/answers/checks/fileTableFrame";
import { rowKeyOf } from "../../src/core/answers/checks/rowResults";
import { everySentence, markedSentences } from "../../src/core/answers/checks/sentences";
import {
  createTableCache,
  tableClaim,
  tableNode,
} from "../../src/core/answers/checks/verifyTables";
import { MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import type { PagePart } from "../../src/core/documents/extract";
import { readMindCheck } from "../../src/shared/mindCheck";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { called, citeOf, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { buildPdf } from "../helpers/pdf";
import { plainDeck, pptxOf, sp, txBody } from "../helpers/pptx";
import { escapeXml, paragraph, table, wordFile } from "../helpers/word";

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
          cells.map((text, column) => ({
            text,
            x: [72, 180, 280, 380, 480][column] ?? 72,
            y: 700 - 14 * at,
          })),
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

  test.each([
    [
      "a first row of figures",
      ["Tenor", "3 m", "6 m", "12 m"],
      ["Standard", "2.10%", "2.45%", "2.80%"],
      ["Premier", "2.35%", "2.70%", "3.10%"],
    ],
    [
      "首行是数值的表头",
      ["期限", "3个月", "6个月", "12个月"],
      ["普通客户", "1.15%", "1.35%", "1.55%"],
      ["贵宾客户", "1.30%", "1.50%", "1.75%"],
    ],
  ])("%s reaches every row's frame and stays asked about", async (_, first, second, third) => {
    const { given, rules } = await checked(name, [first, second, third]);
    const rows = given.filter(({ frame }) => frame.firstRow !== undefined);
    expect(rows.map(({ text }) => text)).toEqual([
      `${first[0]} — ${first.slice(1).join("; ")}`,
      `${second[0]} — ${second.slice(1).join("; ")}`,
      `${third[0]} — ${third.slice(1).join("; ")}`,
    ]);
    expect(new Set(rows.map(({ frame }) => frame.firstRow))).toEqual(
      new Set([`| ${first.join(" | ")} |`]),
    );
    expect(rules).toContain(RULE);
  });

  test("a labelled second heading row reaches firstRow alongside the first", async () => {
    const { given, rules } = await checked(name, [
      ["Loan", "Principal", "Interest"],
      ["Facility", "Due 2025", "Due 2025"],
      ["Term A", "50.0", "2.8"],
      ["Term B", "75.0", "4.5"],
    ]);
    const data = given.find(({ text }) => text.startsWith("Term A"));
    expect(data?.frame.firstRow).toBe(
      "| Loan | Principal | Interest |\n| Facility | Due 2025 | Due 2025 |",
    );
    expect(rules).toContain("up to three leading rows");
  });
});

test("an unheaded Word table with an empty top-left cell or blank data cell keeps firstRow and rowLine", async () => {
  const { given: emptyCorner } = await checked("Terms.docx", [
    ["", "1", "2", "3"],
    ["Speed", "4", "9", "22"],
    ["Clarity", "3", "7", "18"],
  ]);
  expect(emptyCorner.find(({ text }) => text.startsWith("Speed"))?.frame.firstRow).toBe(
    "|  | 1 | 2 | 3 |",
  );

  const { given: blankCell } = await checked("Terms.docx", [
    ["Tenor", "3 m", "6 m", "12 m"],
    ["Standard", "2.10%", "", "2.80%"],
    ["Premier", "2.35%", "2.70%", "3.10%"],
  ]);
  expect(blankCell.find(({ text }) => text.startsWith("Standard"))?.frame).toMatchObject({
    firstRow: "| Tenor | 3 m | 6 m | 12 m |",
    rowLine: "| Standard | 2.10% |  | 2.80% |",
  });
});

test("a PowerPoint table spreads merged upper headings across their covered columns", async () => {
  const uri = "http://schemas.openxmlformats.org/drawingml/2006/table";
  const tc = (text: string, attrs = "") =>
    `<a:tc${attrs}><a:txBody><a:bodyPr/><a:lstStyle/>${
      text ? `<a:p><a:r><a:t>${escapeXml(text)}</a:t></a:r></a:p>` : "<a:p/>"
    }</a:txBody><a:tcPr/></a:tc>`;
  const rows = [
    `<a:tr h="370840">${tc("")}${tc("Revenue", ' gridSpan="2"')}${tc("", ' hMerge="1"')}${tc("Cost", ' gridSpan="2"')}${tc("", ' hMerge="1"')}</a:tr>`,
    `<a:tr h="370840">${["Segment", "Q1", "Q2", "Q1", "Q2"].map((v) => tc(v)).join("")}</a:tr>`,
    `<a:tr h="370840">${["Retail", "120", "135", "80", "88"].map((v) => tc(v)).join("")}</a:tr>`,
    `<a:tr h="370840">${["Online", "95", "110", "55", "62"].map((v) => tc(v)).join("")}</a:tr>`,
  ].join("");
  const grid = `<a:tblGrid>${'<a:gridCol w="1600000"/>'.repeat(5)}</a:tblGrid>`;
  const deck = pptxOf({
    slides: [
      {
        shapes:
          sp({
            id: 2,
            name: "Title",
            ph: '<p:ph type="title"/>',
            body: txBody("<a:p><a:r><a:t>Summary</a:t></a:r></a:p>"),
          }) +
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="1400000"/><a:ext cx="8000000" cy="3600000"/></p:xfrm><a:graphic><a:graphicData uri="${uri}"><a:tbl><a:tblPr/>${grid}${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
      },
    ],
  });
  const given: { text: string; frame: Partial<AgentCheckFrame> }[] = [];
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given & {
      frames?: AgentCheckFrame[];
    };
    while (drawn.task && drawn.sentences?.length) {
      const results = drawn.sentences.map((sentence) => {
        const { id: _, ...frame } = drawn.frames?.find(
          ({ id }) => id === (sentence as { frame?: number }).frame,
        ) ?? { id: 0 };
        given.push({ text: sentence.text, frame });
        return { n: sentence.n, verdict: "nothing to check" };
      });
      drawn = (await called(agent, "report_check", { mindId, task: drawn.task, results })).given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const path = join(sources, "Merged.pptx");
  await writeFile(path, deck);
  const added = await addAndProcess(core, [
    await writeSourceFile(sources, "Letter.md", `${LETTER}\n`),
    path,
  ]);
  const folder = await core.createLibraryGroup({ name: "Merged", description: "" });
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
  await core.checkItem({ item: { kind: "file", documentId: added.at(-1)?.id ?? "" } });
  await expect.poll(() => ended, { timeout: 30_000 }).toBe(1);
  expect(given.find(({ text }) => text.startsWith("Retail"))?.frame.firstRow).toBe(
    "| Segment | Revenue Q1 | Revenue Q2 | Cost Q1 | Cost Q2 |",
  );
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
  expect(
    below.map(({ asked: _, given, ...known }) => ({ ...known, given: { table: given.table } })),
  ).toEqual(rowsOf(headed));
  expect(below.every(({ given }) => Boolean(given.firstRow))).toBe(true);
});

// protects=a table that goes on over the page has its first row asked about once; fails_when=the headings it is given from the page before are asked about again
test("a table over the page carries its first row on, and doesn't ask about it again", () => {
  const page = (number: number, running?: string[]) => ({
    page: number,
    text: "",
    kind: "page" as const,
    label: running ? { running } : null,
  });
  const grid = (headings: string[], cells: string[]): PagePart => ({
    kind: "table",
    grid: { headings, rows: [{ cells, section: false }], numeric: [false, true] },
  });
  const running: PagePart = { kind: "text", text: "Annual report and accounts" };
  const blocks = documentBlocks(
    [page(1), page(2, ["Annual report and accounts"]), page(3, ["Annual report and accounts"])],
    new Map([
      [1, [grid(["Item", "Amount"], ["Fee", "4,000"])]],
      [2, [running, grid(["", ""], ["Rent", "900"])]],
      [3, [running]],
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

test.each([
  [
    "English",
    "Table 2: Warehouse counts by band",
    ["Plan", "24h", "48h", "72h"],
    ["Basic", "5%", "10%", "20%"],
    ["Band", "0 100", "100 200", "200 500"],
    ["North", "42", "68", "19"],
  ],
  [
    "Chinese",
    "表2：按数量分档仓库统计",
    ["方案", "24小时", "48小时", "72小时"],
    ["标准版", "5%", "10%", "20%"],
    ["区域", "0 100", "100 200", "200 500"],
    ["华北", "42", "68", "19"],
  ],
])(
  "a heading between two same-width PDF tables stops headings carrying across pages (%s)",
  (_, title, h1, r1, h2, r2) => {
    const page = (number: number) => ({
      page: number,
      text: "",
      kind: "page" as const,
      label: null,
    });
    const numeric = [false, true, true, true];
    const blocks = documentBlocks(
      [page(1), page(2)],
      new Map([
        [
          1,
          [
            {
              kind: "table",
              grid: { headings: h1, rows: [{ cells: r1, section: false }], numeric },
            },
          ],
        ],
        [
          2,
          [
            { kind: "text", text: title },
            {
              kind: "table",
              grid: {
                headings: ["", "", "", ""],
                rows: [
                  { cells: h2, section: false },
                  { cells: r2, section: false },
                ],
                numeric,
              },
            },
          ],
        ],
      ]),
      [],
    );
    const tables = blocks.filter(({ node }) => node.type === "table");
    expect(tables).toHaveLength(2);
    const secondNode = tables[1]?.node as ReturnType<typeof tableNode>;
    const secondRows = rowsOf(secondNode);
    expect(secondRows.map(({ asked, claim }) => asked ?? claim)).toEqual([
      `${h2[0]} — ${h2.slice(1).join("; ")}`,
      `${r2[0]} — ${r2.slice(1).join("; ")}`,
    ]);
    expect(secondRows[1]?.claim).not.toContain(h1[1]);
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    frag.insert(0, [createElement(secondNode)]);
    const data = everySentence(frag, { headings: true }).find((s) => s.text === r2[0]);
    const ctx = data
      ? fileLineContext(
          data.element,
          { isGiven: false, tables: new Map() },
          "",
          sectionsRead(false),
          createTableCache(),
        )
      : {};
    expect(ctx.frame?.firstRow).toBe(`| ${h2.join(" | ")} |`);
  },
);

test("two PDF tables on following pages with different unproven upper headings stay separate", () => {
  const page = (number: number) => ({
    page: number,
    text: "",
    kind: "page" as const,
    label: null,
  });
  const numeric = [false, true, true, true, true];
  const part = (upper: string, row: string[]): PagePart => ({
    kind: "table",
    grid: {
      headings: ["Segment", "Q1", "Q2", "Q1", "Q2"],
      unprovenHeadings: [upper],
      rows: [{ cells: row, section: false }],
      numeric,
    },
  });
  const blocks = documentBlocks(
    [page(1), page(2)],
    new Map([
      [1, [part("| Revenue | Cost |", ["Retail", "120", "135", "80", "88"])]],
      [2, [part("| Budget | Actual |", ["Online", "95", "110", "55", "62"])]],
    ]),
    [],
  );
  const tables = blocks.filter(({ node }) => node.type === "table");
  expect(tables).toHaveLength(2);
});
