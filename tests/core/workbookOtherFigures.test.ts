/**
 * A workbook's Check gives a cell the Passage of the User's Documents that says another figure for
 * its row and column, also where better-ranked Passages only name the row or agree (#4232).
 */
import { beforeAll, expect, test } from "vitest";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { called, type Given, mindIdOf, runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

interface Words {
  corner: string;
  column: string;
  names: readonly string[];
  filler: (k: number) => string;
  agrees: (row: string, figure: number) => string;
  corrects: (row: string, figure: number) => string;
  namesRow: (row: string) => string;
  namesBoth: (row: string) => string;
  under: (row: string, figure: number) => string;
  besideOwn: (row: string, own: number, figure: number) => string;
  percent: (row: string) => string;
  year: (row: string) => string;
  otherRow: (row: string, figure: number) => string;
  /** A line as long as a PDF's, so a sentence is broken over several. */
  wrapped: (text: string) => string;
}

const EN: Words = {
  corner: "Station",
  column: "Build cost",
  names: ["Airport", "Harbour", "Old Town", "Mill Lane", "Park Gate", "Riverside"].concat([
    "Castle Hill",
    "Elm Grove",
    "Kingsway",
    "Westbrook",
  ]),
  filler: (k) =>
    `Paragraph ${k}: general commentary on weather, ticket halls, cleaning rotas and staff canteens across the whole network, with nothing on any one place.`,
  agrees: (row, figure) => `The build cost of ${row} was ${figure} thousand pounds.`,
  corrects: (row, figure) =>
    `After the audit the build cost of ${row} was restated to ${figure} thousand pounds.`,
  namesRow: (row) =>
    `${row} opened in the spring. Riders like ${row} for its light, and ${row} has a garden.`,
  namesBoth: (row) =>
    `The build cost of ${row} is reviewed by the council; how the build cost of ${row} is met is set out in the plan.`,
  under: (row, figure) =>
    `## ${row}\n\nThe audit puts its build cost at ${figure} thousand pounds.`,
  besideOwn: (row, own, figure) =>
    `The build cost of ${row} was first given as ${own} and corrected to ${figure} thousand pounds.`,
  percent: (row) => `In the last quarter the build cost of ${row} rose by 12%.`,
  year: (row) => `In the end the build cost of ${row} was settled in 2024.`,
  otherRow: (row, figure) =>
    `${row} is long done. The build cost of the depot next door was ${figure} thousand pounds.`,
  wrapped: (text) => text.replace(/(.{40}\S*) /g, "$1\n"),
};

const ZH: Words = {
  corner: "车站",
  column: "建设费用",
  names: ["机场", "港口", "老城", "磨坊", "公园", "河滨", "城堡", "榆园", "王道", "西溪"],
  filler: (k) =>
    `第${"一二三四五六七八九十"[k % 10]}段：本段介绍整个网络的天气、售票大厅、清洁排班和员工食堂的一般情况，不涉及任何一个具体地点，仅供参考，方便读者了解背景。`,
  agrees: (row, figure) => `${row}的建设费用为${figure}千元。`,
  corrects: (row, figure) => `审计后，${row}的建设费用更正为${figure}千元。`,
  namesRow: (row) => `${row}在春天开放。乘客喜欢${row}的采光，${row}还有一个花园。`,
  namesBoth: (row) => `${row}的建设费用由议会审查；${row}的建设费用如何筹措见规划。`,
  under: (row, figure) => `## ${row}\n\n审计认定其建设费用为${figure}千元。`,
  besideOwn: (row, own, figure) => `${row}的建设费用最初报为${own}千元，后更正为${figure}千元。`,
  percent: (row) => `上一季度${row}的建设费用上涨了12%。`,
  year: (row) => `${row}的建设费用最终于2024年结清。`,
  otherRow: (row, figure) => `${row}早已完工。隔壁车辆段的建设费用为${figure}千元。`,
  wrapped: (text) => text.replace(/(.{30})/g, "$1\n"),
};

interface Case {
  name: string;
  /** The text of each Document, its parts far enough apart to be Passages of their own. */
  documents: (words: Words, row: string, own: number, other: number) => string[][];
  /** What the check must be given, or must not be. */
  text: (words: Words, row: string, own: number, other: number) => string;
  given: boolean;
  wrapped?: boolean;
}

const CASES: Case[] = [
  {
    name: "below two places that only name the row",
    documents: (w, row, own, other) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.corrects(row, other)],
    ],
    text: (_w, _row, _own, other) => String(other),
    given: true,
  },
  {
    name: "in a third Document, below a place that names row and column",
    documents: (w, row, own, other) => [
      [w.agrees(row, own)],
      [w.agrees(row, own)],
      [w.namesBoth(row), w.corrects(row, other)],
    ],
    text: (_w, _row, _own, other) => String(other),
    given: true,
  },
  {
    name: "in a sentence broken over a PDF's lines",
    documents: (w, row, own, other) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.corrects(row, other)],
    ],
    text: (_w, _row, _own, other) => String(other),
    given: true,
    wrapped: true,
  },
  {
    name: "under a heading that names the row",
    documents: (w, row, own, other) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.under(row, other)],
    ],
    text: (_w, _row, _own, other) => String(other),
    given: true,
  },
  {
    name: "beside the cell's own figure",
    documents: (w, row, own, other) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.besideOwn(row, own, other)],
    ],
    text: (_w, _row, _own, other) => String(other),
    given: true,
  },
  {
    name: "a percentage, which says nothing of an amount",
    documents: (w, row, own) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.percent(row)],
    ],
    text: () => "12%",
    given: false,
  },
  {
    name: "a year",
    documents: (w, row, own) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.year(row)],
    ],
    text: () => "2024",
    given: false,
  },
  {
    name: "another place's figure in the next sentence",
    documents: (w, row, own, other) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.otherRow(row, other)],
    ],
    text: (_w, _row, _own, other) => String(other),
    given: false,
  },
];

const ownOf = (at: number) => 4100 + at * 37;
const otherOf = (at: number) => 7300 + at * 41;

async function passagesByCell(words: Words): Promise<Map<string, string[]>> {
  const sources = await createSourceFolder();
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Costs").text("A1", words.corner).text("B1", words.column);
  const paths: string[] = [];
  for (const [at, { documents, wrapped }] of CASES.entries()) {
    const row = words.names[at] ?? "";
    sheet.text(`A${at + 2}`, row).number(`B${at + 2}`, ownOf(at));
    for (const [n, parts] of documents(words, row, ownOf(at), otherOf(at)).entries()) {
      const text = parts
        .flatMap((part, i) => [part, ...Array.from({ length: 16 }, (_, k) => words.filler(k + i))])
        .map((paragraph) => (wrapped ? words.wrapped(paragraph) : paragraph))
        .join("\n\n");
      const name = `Doc ${at + 1}${"ABC"[n]}.${wrapped ? "txt" : "md"}`;
      paths.push(await writeSourceFile(sources, name, `${text}\n`));
    }
  }

  const given = new Map<string, string[]>();
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given;
    while (drawn.task && drawn.sentences?.length) {
      const texts = new Map(drawn.passages?.map(({ ref, text }) => [ref, text]));
      for (const { cell, passages } of drawn.sentences)
        if (cell)
          given.set(
            cell,
            (passages ?? []).map((ref) => texts.get(ref) ?? ""),
          );
      const results = drawn.sentences.map(({ n, cell }) =>
        cell ? { n, verdict: "not found", cites: [] } : { n, verdict: "nothing to check" },
      );
      drawn = (await called(agent, "report_check", { mindId, task: drawn.task, results })).given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const file = await writeSourceFile(sources, "Costs.xlsx", book.xlsx());
  const added = await addAndProcess(core, [...paths, file]);
  const folder = await core.createLibraryGroup({ name: "Stations", description: "" });
  for (const { id } of added) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const workbook = added.at(-1);
  if (!workbook) throw new Error("No workbook was added");
  await core.checkItem({ item: { kind: "file", documentId: workbook.id } });
  await expect.poll(() => ends.length, { timeout: 60_000 }).toBe(1);
  return given;
}

test.each([
  ["en", EN],
  ["zh", ZH],
] as const)(
  "a cell is checked against what gives it another figure (%s)",
  async (_, words) => {
    const given = await passagesByCell(words);
    const wrong = CASES.flatMap(({ name, text, given: expected }, at) => {
      const passages = given.get(`Costs!B${at + 2}`) ?? [];
      const row = words.names[at] ?? "";
      const wanted = text(words, row, ownOf(at), otherOf(at));
      if (!passages.some((passage) => passage.includes(String(ownOf(at)))))
        return [`${name}: the Passage that agrees is lost`];
      return passages.some((passage) => passage.includes(wanted)) === expected ? [] : [name];
    });
    expect(wrong).toEqual([]);
  },
  120_000,
);
