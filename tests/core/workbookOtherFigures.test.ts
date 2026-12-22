/**
 * A workbook's Check gives a cell the Passage of the User's Documents that says another figure for
 * its row and column, also where better-ranked Passages only name the row or agree (#4232).
 */
import { beforeAll, expect, test } from "vitest";
import { fitWorkbookCheckPassages } from "../../src/core/agents/fitWorkbookPassages";
import { PassageStatements } from "../../src/core/agents/passageStatements";
import { resolveWorkbookRowPassages } from "../../src/core/agents/workbookRowPassages";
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
  otherColumn: (row: string, figure: number) => string;
  /** What a part of a Document is about, which its sentences don't say again. */
  headings: { year: string; district: string; results: string };
  aside: string;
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
    "Oak Road",
    "Ferry Point",
    "Quarry Bank",
    "Lakeside",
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
  otherColumn: (row, figure) => `Last year the rent of ${row} was ${figure} thousand pounds.`,
  headings: {
    year: "Figures for 2022",
    district: "North district only",
    results: "Results for the year 2022",
  },
  aside:
    "This part looks back at how the plans were drawn up, who was asked, which firms answered and what the council made of their replies in the end.",
  wrapped: (text) => text.replace(/(.{40}\S*) /g, "$1\n"),
};

const ZH: Words = {
  corner: "车站",
  column: "建设费用",
  names: [
    "机场",
    "港口",
    "老城",
    "磨坊",
    "公园",
    "河滨",
    "城堡",
    "榆园",
    "王道",
    "西溪",
    "橡树路",
    "渡口",
    "石场",
    "湖畔",
  ],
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
  otherColumn: (row, figure) => `去年${row}的租金为${figure}千元。`,
  headings: { year: "2022年数据", district: "仅限北区", results: "2022年度结果" },
  aside:
    "本部分回顾当初如何制定计划、征求了哪些人的意见、哪些公司作出答复，以及议会最终如何看待这些答复，仅供读者了解来龙去脉，文中所述均为当时的情形，此后又有不少变化，请以最新的公告为准，并留意各方后来补充的说明与更正。",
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
  /** The heading the figure stands under, which the check must be told. */
  heading?: (words: Words) => string;
}

const underHeading = (
  which: keyof Words["headings"],
  {
    wrapped,
    asides = 3,
    inSection,
  }: { wrapped?: boolean; asides?: number; inSection?: boolean } = {},
): Case => ({
  name: `under a heading that says which figures these are (${which}, ${asides} paragraphs above${inSection ? ", in a section" : ""})`,
  documents: (w, row, own, other) => [
    [
      w.agrees(row, own),
      w.namesRow(row),
      w.namesRow(row),
      [
        inSection ? `# ${w.column}\n\n${w.headings[which]}` : `# ${w.headings[which]}`,
        ...Array.from({ length: asides }, () => w.aside),
        w.agrees(row, other),
      ].join("\n\n"),
    ],
  ],
  text: (_w, _row, _own, other) => String(other),
  given: true,
  heading: (w) => w.headings[which],
  wrapped,
});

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
  {
    name: "another column's figure",
    documents: (w, row, own, other) => [
      [w.agrees(row, own), w.namesRow(row), w.namesRow(row), w.otherColumn(row, other)],
    ],
    text: (_w, _row, _own, other) => String(other),
    given: false,
  },
  underHeading("year"),
  underHeading("district", { wrapped: true }),
  underHeading("district", { wrapped: true, asides: 12 }),
  underHeading("district", { inSection: true }),
  underHeading("results"),
];

const ownOf = (at: number) => 4100 + at * 37;
const otherOf = (at: number) => 7300 + at * 41;

interface GivenPassage {
  text: string;
  location?: string | null;
}

/** The parts far enough apart to be Passages of their own. */
const documentOf = (words: Words, parts: readonly string[], wrapped = false): string =>
  parts
    .flatMap((part, i) => [part, ...Array.from({ length: 16 }, (_, k) => words.filler(k + i))])
    .map((paragraph) => (wrapped ? words.wrapped(paragraph) : paragraph))
    .join("\n\n");

/** The Passages a check of the workbook is given for each cell. */
async function passagesByCell(
  book: WorkbookBuilder,
  documents: readonly { name: string; text: string }[],
): Promise<Map<string, GivenPassage[]>> {
  const sources = await createSourceFolder();
  const paths: string[] = [];
  for (const { name, text } of documents)
    paths.push(await writeSourceFile(sources, name, `${text}\n`));

  const given = new Map<string, GivenPassage[]>();
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given;
    while (drawn.task && drawn.sentences?.length) {
      const byRef = new Map(drawn.passages?.map((passage) => [passage.ref, passage]));
      for (const { cell, passages } of drawn.sentences)
        if (cell)
          given.set(
            cell,
            (passages ?? []).flatMap((ref) => byRef.get(ref) ?? []),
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

const languages = [
  ["en", EN],
  ["zh", ZH],
] as const;

test.each(languages)(
  "a cell is checked against what gives it another figure (%s)",
  async (_, words) => {
    const book = new WorkbookBuilder();
    const sheet = book.sheet("Costs").text("A1", words.corner).text("B1", words.column);
    const files = CASES.flatMap(({ documents, wrapped }, at) => {
      const row = words.names[at] ?? "";
      sheet.text(`A${at + 2}`, row).number(`B${at + 2}`, ownOf(at));
      return documents(words, row, ownOf(at), otherOf(at)).map((parts, n) => ({
        name: `Doc ${at + 1}${"ABC"[n]}.${wrapped ? "txt" : "md"}`,
        text: documentOf(words, parts, wrapped),
      }));
    });
    const given = await passagesByCell(book, files);
    const wrong = CASES.flatMap(({ name, text, given: expected, heading }, at) => {
      const passages = given.get(`Costs!B${at + 2}`) ?? [];
      const row = words.names[at] ?? "";
      const wanted = text(words, row, ownOf(at), otherOf(at));
      if (!passages.some((passage) => passage.text.includes(String(ownOf(at)))))
        return [`${name}: the Passage that agrees is lost`];
      const giving = passages.filter((passage) => passage.text.includes(wanted));
      if (giving.length > 0 !== expected) return [name];
      const under = heading?.(words);
      return under && giving.some(({ text, location }) => !`${location}\n${text}`.includes(under))
        ? [`${name}: given without its heading`]
        : [];
    });
    expect(wrong).toEqual([]);
  },
  120_000,
);

test.each([
  ["en", EN, "Build cost", "Overview", "In 2024 the Elm Grove depot employed 230 staff.", "230"],
  ["zh", ZH, "建设费用", "概览", "2024年榆园车辆段雇用了230名员工。", "230"],
] as const)(
  "a column named only by a year takes a figure of what its sheet is about, never of anything else (%s)",
  async (_, words, sheet, unnamed, staff, staffed) => {
    const [first = "", elmGrove = ""] = [words.names[0], words.names[7]];
    const inYear = (row: string, figure: number) => `2024: ${words.agrees(row, figure)}`;
    const book = new WorkbookBuilder();
    for (const name of [sheet, unnamed])
      book
        .sheet(name)
        .text("A1", words.corner)
        .text("B1", "2024")
        .text("A2", first)
        .number("B2", 4100)
        .text("A3", elmGrove)
        .number("B3", 4500);
    const between = [words.namesRow(first), words.namesRow(first)];
    const besides = [words.namesRow(elmGrove), words.namesRow(elmGrove)];
    const given = await passagesByCell(book, [
      {
        name: "First.md",
        text: documentOf(words, [inYear(first, 4100), ...between, inYear(first, 7300)]),
      },
      {
        name: "Second.md",
        text: documentOf(words, [inYear(elmGrove, 4500), ...besides, staff]),
      },
    ]);
    const has = (cell: string, words: string) =>
      given.get(cell)?.some(({ text }) => text.includes(words));
    expect(has(`${sheet}!B2`, "7300")).toBe(true);
    expect(has(`${unnamed}!B2`, "7300")).toBe(false);
    expect(has(`${sheet}!B3`, staffed)).toBe(false);
    expect(has(`${unnamed}!B3`, staffed)).toBe(false);
  },
  120_000,
);

const candidate = (passageId: string, documentId: string, rank: number, text: string) => ({
  passageId,
  documentId,
  rank,
  text,
});
type Candidate = ReturnType<typeof candidate>;

const cell = { n: 1, text: "4100", cell: "Costs!B2", row: "Harbour", column: "Build cost" };
const agrees = candidate("agrees", "ledger", 1, "The build cost of Harbour was 4100.");

const resolved = (
  found: readonly Candidate[],
  documents: Record<string, Candidate[]>,
  inScope: readonly string[],
) =>
  resolveWorkbookRowPassages<Candidate>([cell], {
    scope: [...new Set(found.map(({ documentId }) => documentId))],
    frameById: new Map(),
    search: async () => [...found],
    // As a window that shows only where a long Passage names the row.
    windowFor: ({ text }) => ({ start: 0, end: Math.min(text.length, 1200) }),
    locationOf: () => null,
    passagesOf: (documentId) => documents[documentId] ?? [],
    statements: new PassageStatements(),
    refreshScope: () => ({
      inScope: new Set(inScope),
      formatWindow: ({ passageId, documentId, text }, { start, end }) => ({
        passageId,
        documentId,
        document: documentId,
        location: null,
        text: text.slice(start, end),
      }),
      resolveCited: (items) => items.map((sentence) => ({ sentence, cited: [], cites: [] })),
    }),
  });

test("a Document no longer in scope when the search is back gives a cell no other figure", async () => {
  const naming = candidate("naming", "audit", 2, "Harbour opened in the spring.");
  const audit = candidate("audit", "audit", 9, "The build cost of Harbour was put at 7300.");
  const texts = async (inScope: string[]) =>
    (await resolved([agrees, naming], { audit: [naming, audit] }, inScope)).flatMap(
      ({ passages }) => passages.map(({ text }) => text),
    );
  expect((await texts(["ledger", "audit"])).join("\n")).toContain("7300");
  expect((await texts(["ledger"])).join("\n")).not.toContain("7300");
});

test.each([
  [
    "another column's figure in the same sentence",
    "The build cost of Harbour was 4100, its rent 900.",
  ],
  ["other rows of a table", `${agrees.text}\n\nHarbour rent 380\nDepot build cost 900`],
])("%s doesn't end the search for a cell's other figure", async (_, text) => {
  const first = candidate("first", "ledger", 1, text);
  const restated = candidate("restated", "ledger", 9, "The build cost of Harbour was put at 7300.");
  const [checked] = await resolved([first], { ledger: [first, restated] }, ["ledger"]);
  expect(checked?.passages.map(({ text }) => text).join("\n")).toContain("7300");
});

const passageOf = (passageId: string, text: string) => ({
  passageId,
  documentId: "ledger",
  document: "Ledger",
  location: null,
  text,
});

/** A part of a Passage a cell is given, as `[passage, span]`. */
const part = (passageId: string, whole: string, text = whole, correcting?: boolean) => {
  const start = whole.indexOf(text);
  const span = {
    start,
    end: start + text.length,
    correcting,
    format: (from: number, to: number) => passageOf(passageId, whole.slice(from, to)),
  };
  return [passageOf(passageId, text), span] as const;
};

const OTHER = "The build cost of Harbour was put at 7300.";
const OPENING = "Harbour opened in the spring.";
const SHARED = `${OPENING} ${OTHER}`;
const LONG = "The council met on Monday. ".repeat(40);

const own = part("own", agrees.text);
const long = part("long", LONG);
const start = part("long", LONG, LONG.slice(0, 260));
const opening = part("shared", SHARED, OPENING);
const other = part("shared", SHARED, OTHER, true);

test.each([
  ["new to the page", [[own, long, other]], OTHER],
  ["already there for the same cell", [[own, long, opening, other]], SHARED],
  [
    "already there for an earlier cell",
    [
      [own, start, opening],
      [own, other, long],
    ],
    SHARED,
  ],
  [
    "given to a cell before",
    [
      [own, start, opening],
      [own, other],
      [own, long],
    ],
    SHARED,
  ],
])("a page is trimmed around the Passage of another figure, %s", (_, cells, kept) => {
  const { passages, sentences } = fitWorkbookCheckPassages(
    cells.map((parts, at) => ({
      sentence: { ...cell, n: at + 1 },
      passages: parts.map(([passage]) => passage),
      cites: [],
      spans: new Map(parts),
      required: new Set([own[0]]),
    })),
    (sentences, passages) => ({ sentences, passages }),
    new Map(),
    () => true,
    (value) => JSON.stringify(value).length < 1200,
  );
  expect(passages.map(({ text }) => text)).toEqual([agrees.text, kept]);
  expect(sentences).toHaveLength(cells.length);
  expect(sentences.at(-1)?.passages).toContain(passages[0]?.ref);
});
