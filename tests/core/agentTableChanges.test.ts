/**
 * An outside agent changes a table in a Note by the names `read_mind` gives (#3958): a table's own
 * name stands on the line before its rows, a table sent there or to one of its cells replaces it in
 * place, rows sent after a cell join its table, and taking the name out takes the table out. What
 * the table already held stays as it was where the agent sent it back unchanged.
 */
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  ChangeRefused,
  type NamedChange,
  type NamedNote,
  type NamedOptions,
  namedNote,
  proposeNamed,
  settledOf,
} from "../../src/core/agents/proposals";
import type { NoteVisuals } from "../../src/core/agents/visuals";
import { createElement, nodeOf } from "../../src/core/answers/blocks";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  FOOTNOTE_NODE,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
} from "../../src/core/api";
import { plainText } from "../../src/core/mindText";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { NodeJSON } from "../../src/shared/blockJson";
import { chartFromTable, gridOfTable, readChart, redrawnData } from "../../src/shared/charts";
import { hasMarkIn } from "../../src/shared/markKeys";
import {
  decideProposals,
  outOfDateProposals,
  pendingProposals,
  readProposalAttribute,
} from "../../src/shared/proposals";
import { type Citable, optionsWith, QUOTES, REQUEST, tides } from "../helpers/agentChanges";

const schema = getSchema(noteExtensions());

const cite = (token: Citable, id: string): JSONContent => ({
  type: CITATION_NODE,
  attrs: {
    id,
    passageId: `passage-${token}`,
    documentId: "moon",
    documentName: "Moon",
    contentHash: "hash-moon",
    quote: QUOTES[token],
    check: "found",
  },
});
let made = 0;
const paragraph = (...content: (string | JSONContent)[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: `p-${++made}` },
  content: content.map((each) => (typeof each === "string" ? { type: "text", text: each } : each)),
});
const cell = (type: "tableHeader" | "tableCell", ...content: (string | JSONContent)[]) => ({
  type,
  attrs: { colspan: 1, rowspan: 1 },
  content: [paragraph(...content)],
});
const row = (type: "tableHeader" | "tableCell", ...cells: (string | JSONContent)[][]) => ({
  type: "tableRow",
  content: cells.map((content) => cell(type, ...content)),
});

/** Key figures: a heading, a table whose figures cite, and a paragraph after it. */
const FIGURES: JSONContent[] = [
  {
    type: "heading",
    attrs: { id: "h1", level: 2 },
    content: [{ type: "text", text: "Key figures" }],
  },
  {
    type: "table",
    attrs: { id: "t1" },
    content: [
      row("tableHeader", ["Item"], ["Figure"]),
      row("tableCell", ["Licence"], ["1,150 a year ", cite("moona001", "c1")]),
      row("tableCell", ["Payback"], ["14 months ", cite("moonb002", "c2")]),
      row("tableCell", ["Budget"], ["48,000"]),
    ],
  },
  paragraph("The rollout starts in January."),
];

function noteOf(content: JSONContent[]) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  prosemirrorToYXmlFragment(schema.nodeFromJSON({ type: "doc", content }), blocks);
  return { doc, blocks };
}

const WORDS = {
  citation: (attributes: Record<string, unknown>) => {
    const token = Object.entries(QUOTES).find(([, quote]) => quote === attributes.quote)?.[0];
    return token ? `[cite:${token}]` : null;
  },
  waiting: "(waiting)",
  busy: "(busy)",
};

const KNOWN = new Set(["c1", "c2", "c3", "c5", "c6", "n1", "n2", "n9"]);

const taken = (element: Y.XmlElement) =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "delete";

/**
 * A Block's or cell's words as they will be: each Citation and footnote the Note had as ‹c1› or
 * ‹n1› by its id, a new footnote by its words, checked words in « », a cell's paragraphs apart.
 */
function cellWords(element: Y.XmlElement): string {
  const words: string[] = [];
  const visit = (node: Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          if (typeof run.insert !== "string") continue;
          if (hasMarkIn(PROPOSAL_DELETE_MARK, run.attributes)) continue;
          words.push(hasMarkIn(CLAIM_CHECK_MARK, run.attributes) ? `«${run.insert}»` : run.insert);
        }
      } else if (child instanceof Y.XmlElement) {
        if (taken(child)) continue;
        const id = child.getAttribute("id");
        const known = typeof id === "string" && KNOWN.has(id) ? id : null;
        if (child.nodeName === CITATION_NODE) words.push(`‹${known ?? "new"}›`);
        else if (child.nodeName === FOOTNOTE_NODE) words.push(`‹${known ?? cellWords(child)}›`);
        else if (child.nodeName === CALCULATED_FIGURE_NODE) words.push(`‹=${String(id)}›`);
        else visit(child);
      }
    }
  };
  if (element.nodeName !== "tableCell" && element.nodeName !== "tableHeader") visit(element);
  else
    return element
      .toArray()
      .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement && !taken(child))
      .map(cellWords)
      .join(" / ");
  return words.join("").trim();
}

/**
 * The Note's Blocks, a table as its rows: each cell's words, with + before a row or cell a change
 * adds, - before one it takes out, and ~ before a cell whose words it changes.
 */
function shape(blocks: Y.XmlFragment): string[] {
  const kindOf = (element: Y.XmlElement, cell = false) => {
    const attribute = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attribute) return attribute.kind === "insert" ? "+" : "-";
    return cell && pendingProposals(element).length > 0 ? "~" : "";
  };
  return blocks.toArray().flatMap((block) => {
    if (!(block instanceof Y.XmlElement)) return [];
    if (block.nodeName !== "table")
      return [`${kindOf(block)}${block.nodeName}: ${cellWords(block)}`];
    return [
      `${kindOf(block)}table`,
      ...block.toArray().map((each) => {
        if (!(each instanceof Y.XmlElement)) return "";
        const cells = each
          .toArray()
          .map((one) =>
            one instanceof Y.XmlElement ? `${kindOf(one, true)}${cellWords(one)}` : "",
          );
        return `${kindOf(each)}| ${cells.join(" | ")} |`;
      }),
    ];
  });
}

const nameAt = (read: NamedNote, name: string) => {
  const at = read.paragraphs.findIndex((each) => each.name === name);
  if (at < 0) throw new Error(`No ${name} in the reading.`);
  return at;
};

let ids = 0;

/** The agent's changes as `changes` names them, in a Note of `content`: what is left waiting. */
function proposed(
  content: JSONContent[],
  changes: (named: (name: string) => number) => NamedChange[],
  reading: NamedOptions = {},
) {
  const { doc, blocks } = noteOf(content);
  const read = namedNote(blocks, WORDS, reading);
  const before = blocks.toJSON();
  let refused: ChangeRefused | null = null;
  doc.transact(() => {
    try {
      proposeNamed(
        blocks,
        read,
        changes((name) => nameAt(read, name)),
        optionsWith(() => `id-${++ids}`),
      );
    } catch (error) {
      if (!(error instanceof ChangeRefused)) throw error;
      refused = error;
    }
  });
  const waiting = shape(blocks);
  const proposals = pendingProposals(blocks).length;
  doc.transact(() => decideProposals(blocks, () => true, "accept"));
  return { refused, before, blocks, waiting, proposals, accepted: shape(blocks) };
}

const pipe = (...rows: string[][]) =>
  rows
    .flatMap((cells, at) => [
      `| ${cells.join(" | ")} |`,
      ...(at === 0 ? [`| ${cells.map(() => "---").join(" | ")} |`] : []),
    ])
    .join("\n");

const SENT = pipe(
  ["Item", "Figure"],
  ["Licence", "1,150 a year [cite:moona001]"],
  ["Payback", "14 months [cite:moonb002]"],
  ["Budget", "£48,000"],
  ["Staff", "11 people [cite:moonc003]"],
);

describe("an outside agent's changes to a table (#3958)", () => {
  // protects=read_mind names a table on the line before its rows, its cells keep a name each, and the names after it move on by one; fails_when=the table has no name of its own or a cell loses its name
  it("reads a table's own name on the line before its rows", () => {
    const read = namedNote(noteOf(FIGURES).blocks, WORDS);
    expect(read.text).toBe(
      [
        "¶1 ## Key figures",
        "",
        "¶2",
        "| ¶3 Item | ¶4 Figure |",
        "| --- | --- |",
        "| ¶5 Licence | ¶6 1,150 a year [cite:moona001] |",
        "| ¶7 Payback | ¶8 14 months [cite:moonb002] |",
        "| ¶9 Budget | ¶10 48,000 |",
        "",
        "¶11 The rollout starts in January.",
      ].join("\n"),
    );
  });

  // protects=a table sent to its own name, or to one of its cells with or without the removal of its other cells, changes the table in place: the row it adds and the cell it changes wait, the cells sent back as they were hold no change and keep their Citations; fails_when=a second table lands beside the first, an empty table is left, or an unchanged cell is rewritten
  it.each([
    [
      "its name",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶2"), text: SENT },
      ],
    ],
    [
      "its heading cell",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶3"), text: SENT },
      ],
    ],
    [
      "its heading cell, its other cells taken out",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶3"), text: SENT },
        ...["¶4", "¶5", "¶6", "¶7", "¶8", "¶9", "¶10"].map(
          (name): NamedChange => ({ kind: "remove", at: named(name) }),
        ),
      ],
    ],
  ])("replaces a table sent to %s in its place, cell by cell", (_, changes) => {
    const { refused, waiting, accepted } = proposed(FIGURES, changes);
    expect(refused).toBeNull();
    expect(waiting).toEqual([
      "heading: Key figures",
      "table",
      "| Item | Figure |",
      "| Licence | 1,150 a year ‹c1› |",
      "| Payback | 14 months ‹c2› |",
      "| Budget | ~£48,000 |",
      "+| Staff | 11 people ‹new› |",
      "paragraph: The rollout starts in January.",
    ]);
    expect(accepted).toEqual(waiting.map((line) => line.replace(/[+~]/g, "")));
  });

  // protects=prose sent to a table's name is refused with the ways out and nothing written, as it would take the place of every row (#4033), and a table with another column replaces it with each row's cells kept; fails_when=prose takes the table's place or lands beside it, or a column is added as a second table
  it("refuses words alone sent to a table's name, and adds a column sent with its rows", () => {
    const words = proposed(FIGURES, (named) => [
      { kind: "rewrite", at: named("¶2"), text: "The figures are in the plan." },
    ]);
    expect(words.refused).toMatchObject({
      key: "agents.propose.tableWords",
      paragraph: "¶2",
      values: { rows: 4, before: "¶1+" },
    });
    expect(words.blocks.toJSON()).toEqual(words.before);
    const column = proposed(FIGURES, (named) => [
      {
        kind: "rewrite",
        at: named("¶2"),
        text: pipe(
          ["Item", "Figure", "Source"],
          ["Licence", "1,150 a year [cite:moona001]", "Finance"],
          ["Payback", "14 months [cite:moonb002]", "Finance"],
          ["Budget", "48,000", "North"],
        ),
      },
    ]);
    expect(column.waiting.slice(1, 6)).toEqual([
      "table",
      "| Item | Figure | +Source |",
      "| Licence | 1,150 a year ‹c1› | +Finance |",
      "| Payback | 14 months ‹c2› | +Finance |",
      "| Budget | 48,000 | +North |",
    ]);
  });

  // protects=rows sent after a cell join its table after that cell's row, rows after the table's name go at its end, and a table under the same heading row sent after a cell gives its rows, in English and Chinese; fails_when=the rows land as a paragraph of pipes or as a second table
  it("adds rows sent after a cell to its table, after that cell's row", () => {
    expect(
      proposed(FIGURES, (named) => [
        { kind: "add", after: named("¶8"), text: "| Staff | 11 people |\n| 平板 | 40 台 |" },
      ]).waiting.slice(1, 7),
    ).toEqual([
      "table",
      "| Item | Figure |",
      "| Licence | 1,150 a year ‹c1› |",
      "| Payback | 14 months ‹c2› |",
      "+| Staff | 11 people |",
      "+| 平板 | 40 台 |",
    ]);
    expect(
      proposed(FIGURES, (named) => [
        { kind: "add", after: named("¶2"), text: "| Staff | 11 people |" },
      ]).accepted.slice(1, 7),
    ).toEqual([
      "table",
      "| Item | Figure |",
      "| Licence | 1,150 a year ‹c1› |",
      "| Payback | 14 months ‹c2› |",
      "| Budget | 48,000 |",
      "| Staff | 11 people |",
    ]);
    expect(
      proposed(FIGURES, (named) => [
        { kind: "add", after: named("¶5"), text: pipe(["Item", "Figure"], ["Staff", "11 people"]) },
      ]).accepted.slice(2, 5),
    ).toEqual(["| Item | Figure |", "| Licence | 1,150 a year ‹c1› |", "| Staff | 11 people |"]);
  });

  // protects=a row whose cells are all taken out goes as a row, a column as a column, and the table as a table, by its name in one change or by every cell; fails_when=an empty row, column or table is left
  it("takes out a row, a column, or the whole table", () => {
    const rowOut = proposed(FIGURES, (named) => [
      { kind: "remove", at: named("¶7") },
      { kind: "remove", at: named("¶8") },
    ]);
    expect(rowOut.waiting[4]).toBe("-| Payback | 14 months ‹c2› |");
    expect(rowOut.accepted.slice(1, 5)).toEqual([
      "table",
      "| Item | Figure |",
      "| Licence | 1,150 a year ‹c1› |",
      "| Budget | 48,000 |",
    ]);
    const columnOut = proposed(FIGURES, (named) =>
      ["¶4", "¶6", "¶8", "¶10"].map((name): NamedChange => ({ kind: "remove", at: named(name) })),
    );
    expect(columnOut.accepted.slice(1, 6)).toEqual([
      "table",
      "| Item |",
      "| Licence |",
      "| Payback |",
      "| Budget |",
    ]);
    const tableOut = proposed(FIGURES, (named) => [{ kind: "remove", at: named("¶2") }]);
    expect(tableOut.proposals).toBe(1);
    expect(tableOut.accepted).toEqual([
      "heading: Key figures",
      "paragraph: The rollout starts in January.",
    ]);
    expect(
      proposed(FIGURES, (named) =>
        ["¶3", "¶4", "¶5", "¶6", "¶7", "¶8", "¶9", "¶10"].map(
          (name): NamedChange => ({ kind: "remove", at: named(name) }),
        ),
      ).accepted,
    ).toEqual(tableOut.accepted);
  });

  // protects=two cells rewritten by name change those two cells only, as before; fails_when=another cell gains a change
  it("rewrites two cells by their names and nothing else", () => {
    const { waiting } = proposed(FIGURES, (named) => [
      { kind: "rewrite", at: named("¶6"), text: "1,150 a shop a year [cite:moona001]" },
      { kind: "rewrite", at: named("¶10"), text: "£48,000" },
    ]);
    expect(waiting.slice(2, 6)).toEqual([
      "| Item | Figure |",
      "| Licence | ~1,150 a shop a year ‹c1› |",
      "| Payback | 14 months ‹c2› |",
      "| Budget | ~£48,000 |",
    ]);
  });

  // protects=what would land as other than what was sent is refused in words that say what to send, with nothing written: rows after a paragraph outside a table, a table with other words for a cell, a table changed twice in one call, words and rows for one cell, and a merged table's rows; fails_when=any of them lands as a pipe paragraph or a second table with "applied"
  it.each([
    [
      "rows after a paragraph outside a table",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "add", after: named("¶1"), text: "| Staff | 11 people |" },
      ],
      "agents.propose.table",
      "¶1+",
    ],
    [
      "a table and other words for a cell",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶3"), text: `The figures.\n\n${SENT}` },
      ],
      "agents.propose.tableAndText",
      "¶3",
    ],
    [
      "a table and a change of one of its cells",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶2"), text: SENT },
        { kind: "rewrite", at: named("¶6"), text: "1,200 a year" },
      ],
      "agents.propose.tableTwice",
      "¶6",
    ],
    [
      "a cell's words and rows after them",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶10"), text: "48,000 |\n| Staff | 11 people |" },
      ],
      "agents.propose.table",
      "¶10",
    ],
  ])("refuses %s, with nothing written", (_, changes, key, name) => {
    const { refused, before, blocks } = proposed(FIGURES, changes);
    expect(refused).toMatchObject({ key, paragraph: name });
    expect(blocks.toJSON()).toBe(before);
  });

  // protects=a table with merged cells keeps its rows and columns: a cell's words change by its name, and the table sent whole or a new row is refused in words, since rows sent back can't say which cells are merged; fails_when=a merged table is rebuilt and loses its merged cells, or lands with a cell too many in a row
  it("changes a merged table's cells by name, and refuses it sent whole or a new row", () => {
    const merged: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t2" },
        content: [
          {
            type: "tableRow",
            content: [
              cell("tableHeader", "Item"),
              { ...cell("tableHeader", "2024"), attrs: { colspan: 2, rowspan: 1 } },
            ],
          },
          row("tableCell", [], ["H1"], ["H2"]),
          row("tableCell", ["Licence"], ["1,150"], ["1,200 ", cite("moona001", "c1")]),
        ],
      },
    ];
    expect(namedNote(noteOf(merged).blocks, WORDS).text).toBe(
      [
        "¶1",
        "| ¶2 Item | ¶3 2024 |",
        "| --- | --- |",
        "|  | ¶4 H1 | ¶5 H2 |",
        "| ¶6 Licence | ¶7 1,150 | ¶8 1,200 [cite:moona001] |",
      ].join("\n"),
    );
    expect(
      proposed(merged, (named) => [{ kind: "rewrite", at: named("¶7"), text: "1,160" }]).accepted,
    ).toEqual(["table", "| Item | 2024 |", "|  | H1 | H2 |", "| Licence | 1,160 | 1,200 ‹c1› |"]);
    const words = proposed(merged, (named) => [
      { kind: "rewrite", at: named("¶1"), text: "No figures yet." },
    ]);
    expect(words.refused).toMatchObject({
      key: "agents.propose.tableWords",
      values: { rows: 3, before: "¶0+" },
    });
    expect(words.blocks.toJSON()).toEqual(words.before);
    expect(proposed(merged, (named) => [{ kind: "remove", at: named("¶1") }]).accepted).toEqual([]);
    for (const changes of [
      (named: (name: string) => number): NamedChange[] => [
        {
          kind: "rewrite",
          at: named("¶1"),
          text: "| Item | 2024 |\n| --- | --- |\n|  | H1 | H2 |\n| Licence | 1,160 | 1,200 [cite:moona001] |",
        },
      ],
      (named: (name: string) => number): NamedChange[] => [
        { kind: "add", after: named("¶8"), text: "| Tablets | 40 | 42 |" },
      ],
      (named: (name: string) => number): NamedChange[] => [
        { kind: "remove", at: named("¶6") },
        { kind: "remove", at: named("¶7") },
        { kind: "remove", at: named("¶8") },
      ],
    ]) {
      const { refused, before, blocks } = proposed(merged, changes);
      expect(refused).toMatchObject({ key: "agents.propose.tableMerged" });
      expect(blocks.toJSON()).toBe(before);
    }
  });

  // protects=a table of 210 rows is taken out by its name in one change, gains three rows after its last cell as three changes, and has two cells rewritten as two; fails_when=a change for each cell is needed or rows are written as a second table
  it("changes a table of 210 rows in a few changes", () => {
    const big: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t3" },
        content: [
          row("tableHeader", ["Store"], ["Waste"]),
          ...Array.from({ length: 210 }, (_, at) =>
            row("tableCell", [`Store ${at + 1}`], [`${at + 10} loaves`]),
          ),
        ],
      },
    ];
    const read = namedNote(noteOf(big).blocks, WORDS);
    const last = read.paragraphs.at(-1)?.name ?? "";
    expect(proposed(big, (named) => [{ kind: "remove", at: named("¶1") }]).proposals).toBe(1);
    const rows = proposed(big, (named) => [
      {
        kind: "add",
        after: named(last),
        text: "| Store 211 | 9 |\n| Store 212 | 8 |\n| Store 213 | 7 |",
      },
    ]);
    expect(rows.proposals).toBe(3);
    expect(rows.accepted.slice(-3)).toEqual([
      "| Store 211 | 9 |",
      "| Store 212 | 8 |",
      "| Store 213 | 7 |",
    ]);
    expect(
      proposed(big, (named) => [
        { kind: "rewrite", at: named("¶5"), text: "12 loaves" },
        { kind: "rewrite", at: named(last), text: "200 loaves" },
      ]).proposals,
    ).toBe(2);
  });
});

const footnote = (id: string, text: string): JSONContent => ({
  type: FOOTNOTE_NODE,
  attrs: { id },
  content: [{ type: "text", text }],
});
const checked = (text: string): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: CLAIM_CHECK_MARK, attrs: { id: "k1", state: "found", text } }],
});

/**
 * A table whose cells hold what a change must keep: a footnote and a Citation, checked words and a
 * footnote, and a Citation the agent may only keep; then a paragraph.
 */
const HELD: JSONContent[] = [
  {
    type: "table",
    attrs: { id: "t4" },
    content: [
      row("tableHeader", ["Item"], ["Figure"]),
      row(
        "tableCell",
        ["Licence"],
        ["1,150 a year", footnote("n1", "Licence note"), " ", cite("moona001", "c1")],
      ),
      row("tableCell", ["Payback"], [checked("14 months"), footnote("n2", "Payback note")]),
      row(
        "tableCell",
        ["Budget"],
        ["48,000 ", { type: CITATION_NODE, attrs: { ...tides, id: "c3" } }],
      ),
    ],
  },
  paragraph("The rollout starts in January."),
];
const H: [string, string] = ["Item", "Figure"];
const L: [string, string] = ["Licence", "1,150 a year[note:1] [cite:moona001]"];
const P: [string, string] = ["Payback", "14 months[note:2]"];
const B: [string, string] = ["Budget", "48,000 [kept:2]"];
const HELD_ROWS = ["| Item | Figure |", "| Licence | 1,150 a year‹n1› ‹c1› |"];
const PAYBACK = "| Payback | «14 months»‹n2› |";
const BUDGET = "| Budget | 48,000 ‹c3› |";

/** Two paragraphs in one cell, the second with a footnote. */
const TWO: JSONContent[] = [
  {
    type: "table",
    attrs: { id: "t5" },
    content: [
      row("tableHeader", ["Item"], ["Figure"]),
      {
        type: "tableRow",
        content: [
          cell("tableCell", "Licence"),
          {
            type: "tableCell",
            attrs: { colspan: 1, rowspan: 1 },
            content: [
              paragraph("1,150 a year"),
              paragraph("paid in March", footnote("n9", "March note")),
            ],
          },
        ],
      },
    ],
  },
];

const table =
  (text: string) =>
  (named: (name: string) => number): NamedChange[] => [{ kind: "rewrite", at: named("¶1"), text }];

describe("what a table's cells hold, kept where each cell goes (#3958)", () => {
  // protects=read_mind numbers a table's footnotes and Citations across all its cells, so no two cells read the same handle; fails_when=each cell numbers its own and two cells read [note:1]
  it("numbers a table's footnotes and Citations across its cells", () => {
    expect(namedNote(noteOf(HELD).blocks, WORDS).text).toBe(
      [
        "¶1",
        "| ¶2 Item | ¶3 Figure |",
        "| --- | --- |",
        "| ¶4 Licence | ¶5 1,150 a year[note:1] [cite:moona001] |",
        "| ¶6 Payback | ¶7 14 months[note:2] |",
        "| ¶8 Budget | ¶9 48,000 [kept:2] |",
        "",
        "¶10 The rollout starts in January.",
      ].join("\n"),
    );
  });

  // protects=every way a table sent to its name moves, adds or takes out rows and columns keeps each footnote, Citation and checked words of a cell sent back with them, under their ids, in the cell they were sent in; fails_when=a footnote turns into the text [note:1], moves to another cell, or a check or Citation is lost
  it.each([
    [
      "rows put in another order",
      table(pipe(H, L, B, P)),
      ["table", ...HELD_ROWS, BUDGET, PAYBACK],
    ],
    [
      "a row added and a column taken out",
      table(pipe([H[1]], [L[1]], [P[1]], [B[1]], ["11 people"])),
      [
        "table",
        "| Figure |",
        "| 1,150 a year‹n1› ‹c1› |",
        "| «14 months»‹n2› |",
        "| 48,000 ‹c3› |",
        "| 11 people |",
      ],
    ],
    [
      "the first row taken out and the next one's first cell renamed",
      table(pipe(H, ["Payback period", P[1]], B)),
      ["table", "| Item | Figure |", "| Payback period | «14 months»‹n2› |", BUDGET],
    ],
    [
      "a column put in the middle",
      table(
        pipe(
          ["Item", "Source", "Figure"],
          ["Licence", "Finance", L[1]],
          ["Payback", "", P[1]],
          ["Budget", "North", B[1]],
        ),
      ),
      [
        "table",
        "| Item | Source | Figure |",
        "| Licence | Finance | 1,150 a year‹n1› ‹c1› |",
        "| Payback |  | «14 months»‹n2› |",
        "| Budget | North | 48,000 ‹c3› |",
      ],
    ],
    [
      "words before the table",
      table(`Figures for 2025:\n\n${pipe(H, L, P, B)}`),
      ["paragraph: Figures for 2025:", "table", ...HELD_ROWS, PAYBACK, BUDGET],
    ],
    [
      "a line after the table",
      table(`${pipe(H, L, P, B)}\n\nSource: the plan.`),
      ["table", ...HELD_ROWS, PAYBACK, BUDGET, "paragraph: Source: the plan."],
    ],
    [
      "a footnote moved to another cell",
      table(
        pipe(H, ["Licence", "1,150 a year [cite:moona001]"], P, [
          "Budget",
          "48,000[note:1] [kept:2]",
        ]),
      ),
      [
        "table",
        "| Item | Figure |",
        "| Licence | 1,150 a year ‹c1› |",
        PAYBACK,
        "| Budget | 48,000‹Licence note› ‹new› |",
      ],
    ],
  ])("keeps what each cell holds with %s", (_, changes, table) => {
    const { refused, accepted } = proposed(HELD, changes);
    expect(refused).toBeNull();
    expect(accepted.filter((line) => line !== "paragraph: The rollout starts in January.")).toEqual(
      table,
    );
  });

  // protects=the status read after a cell's name, copied back with its words, is not words of the cell: rows pair without it and the footnote stays in its cell; fails_when=the status makes every cell read as changed and rows pair by place
  it("pairs rows without the statuses read after cells' names", () => {
    const users = { wrote: "(the User wrote this)", changed: "(the User changed this)" };
    const read = namedNote(noteOf(HELD).blocks, WORDS, { users });
    expect(read.text).toContain(
      "| ¶6 (the User wrote this) Payback | ¶7 (the User wrote this) 14 months[note:2] |",
    );
    const sent = read.text
      .split("\n")
      .filter((line) => line.startsWith("|") && !line.includes("Licence"))
      .join("\n")
      .replace(/¶\d+ ?/g, "")
      .replace("(the User wrote this) Payback", "(the User wrote this) Payback period");
    const { refused, proposals, accepted } = proposed(HELD, table(sent), { users });
    expect(refused).toBeNull();
    expect(proposals).toBe(2);
    expect(accepted.slice(0, 4)).toEqual([
      "table",
      "| Item | Figure |",
      "| Payback period | «14 months»‹n2› |",
      BUDGET,
    ]);
  });

  // protects=a table sent back as read holds no change, and one cell changed in it is one change of that cell, a backslash before a pipe read and sent back as it was; fails_when=an unchanged table gains changes or the backslash cell is rewritten
  it("changes only the cells whose words changed", () => {
    expect(proposed(HELD, table(pipe(H, L, P, B))).proposals).toBe(0);
    const pipes: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t6" },
        content: [
          row("tableHeader", ["Path"], ["Size"]),
          row("tableCell", ["C:\\|share"], ["10"]),
          row("tableCell", ["D"], ["20"]),
        ],
      },
    ];
    const sent = namedNote(noteOf(pipes).blocks, WORDS)
      .text.split("\n")
      .filter((line) => line.startsWith("|"))
      .join("\n")
      .replace(/¶\d+ ?/g, "")
      .replace("20", "21");
    const changed = proposed(pipes, table(sent));
    expect(changed.proposals).toBe(1);
    expect(changed.accepted).toEqual([
      "table",
      "| Path | Size |",
      "| C:\\|share | 10 |",
      "| D | 21 |",
    ]);
  });

  // protects=a cell of two paragraphs is changed by its paragraphs' names, sent back with them or by each name, and sent as one paragraph is refused in words; fails_when=its paragraphs are joined into one and the second one's footnote is lost
  it("changes a cell of two paragraphs by their names, and refuses it joined", () => {
    expect(namedNote(noteOf(TWO).blocks, WORDS).text).toContain(
      "| ¶4 Licence | ¶5 1,150 a year ¶6 paid in March[note:1] |",
    );
    const joined = proposed(TWO, table(pipe(H, ["Licence", "1,250 a year paid in March[note:1]"])));
    expect(joined.refused).toMatchObject({
      key: "agents.propose.tableParagraphs",
      paragraph: "¶5",
      values: { names: "¶5, ¶6" },
    });
    expect(joined.blocks.toJSON()).toBe(joined.before);
    // So it is when the table is written whole, here with words before it.
    const whole = (cell: string) => table(`Figures:\n\n${pipe(H, ["Licence", cell])}`);
    const rebuilt = proposed(TWO, whole("1,250 a year paid in March[note:1]"));
    expect(rebuilt.refused).toMatchObject({
      key: "agents.propose.tableParagraphs",
      paragraph: "¶5",
    });
    expect(rebuilt.blocks.toJSON()).toBe(rebuilt.before);
    expect(proposed(TWO, whole("¶5 1,250 a year ¶6 paid in March[note:1]")).accepted).toEqual([
      "paragraph: Figures:",
      "table",
      "| Item | Figure |",
      "| Licence | 1,250 a year / paid in March‹n9› |",
    ]);
    const kept = ["table", "| Item | Figure |", "| Licence | 1,250 a year / paid in March‹n9› |"];
    for (const changes of [
      table(pipe(H, ["Licence", "¶5 1,250 a year ¶6 paid in March[note:1]"])),
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶5"), text: "1,250 a year" },
      ],
    ]) {
      const { refused, proposals, accepted } = proposed(TWO, changes);
      expect(refused).toBeNull();
      expect(proposals).toBe(1);
      expect(accepted).toEqual(kept);
    }
    expect(
      proposed(TWO, table(pipe(H, ["Licence", "1,150 a year paid in March[note:1]"]))).proposals,
    ).toBe(0);
  });

  // protects=one paragraph of a cell taken out in the same call as a row added, or as a column taken out and a row added, is taken out with its footnote, the cell's other paragraph kept, in the same table; fails_when=the row lands and the paragraph stays, answered applied, or a second table is written
  it.each([
    [
      "a row added",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "remove", at: named("¶6") },
        { kind: "add", after: named("¶5"), text: "| Staff | 11 |" },
      ],
      ["table", "| Item | Figure |", "| Licence | ~1,150 a year |", "+| Staff | 11 |"],
      ["table", "| Item | Figure |", "| Licence | 1,150 a year |", "| Staff | 11 |"],
    ],
    [
      "a column taken out and a row added",
      (named: (name: string) => number): NamedChange[] => [
        ...["¶2", "¶4", "¶6"].map((name): NamedChange => ({ kind: "remove", at: named(name) })),
        { kind: "add", after: named("¶5"), text: "| 11 |" },
      ],
      ["table", "| -Item | Figure |", "| -Licence | ~1,150 a year |", "+| - | 11 |"],
      ["table", "| Figure |", "| 1,150 a year |", "| 11 |"],
    ],
  ])(
    "takes one paragraph of a cell out with %s in the same call",
    (_, changes, waiting, accepted) => {
      const result = proposed(TWO, changes);
      expect(result.refused).toBeNull();
      expect(result.waiting).toEqual(waiting);
      expect(result.accepted).toEqual(accepted);
    },
  );

  // protects=a cell sent with its name keeps what that cell holds, a check mark too, when a new cell with the same words is put before it, in place and written whole; fails_when=the new cell takes the check of the cell its words match first
  it.each([
    ["in place", ""],
    ["written whole", "Before:\n\n"],
  ])("keeps a checked cell's check with the cell its name names, %s", (_, before) => {
    const okay: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t9" },
        content: [
          row("tableHeader", ["Item"], ["State"]),
          row("tableCell", ["A"], [checked("OK")]),
          row("tableCell", ["B"], ["Late"]),
        ],
      },
    ];
    expect(namedNote(noteOf(okay).blocks, WORDS).text).toContain("| ¶4 A | ¶5 OK |");
    const sent = pipe(["Item", "State"], ["Z", "OK"], ["¶4 A", "¶5 OK"], ["B", "Late"]);
    const { refused, accepted } = proposed(okay, table(`${before}${sent}`));
    expect(refused).toBeNull();
    expect(accepted).toEqual([
      ...(before ? ["paragraph: Before:"] : []),
      "table",
      "| Item | State |",
      "| Z | OK |",
      "| A | «OK» |",
      "| B | Late |",
    ]);
  });

  // protects=two columns put in, one between two and one at the end, land where they were sent, each cell beside the cells it was sent beside; fails_when=the second goes in before the cell it was sent after
  it("puts two columns in where they were sent", () => {
    const sent = pipe(
      ["Item", "X", "Figure", "Y"],
      ["Licence", "x1", L[1], "y1"],
      ["Payback", "x2", P[1], "y2"],
      ["Budget", "x3", B[1], "y3"],
    );
    const { refused, waiting, accepted } = proposed(HELD, table(sent));
    expect(refused).toBeNull();
    expect(waiting.slice(0, 5)).toEqual([
      "table",
      "| Item | +X | Figure | +Y |",
      "| Licence | +x1 | 1,150 a year‹n1› ‹c1› | +y1 |",
      "| Payback | +x2 | «14 months»‹n2› | +y2 |",
      "| Budget | +x3 | 48,000 ‹c3› | +y3 |",
    ]);
    expect(accepted).toEqual(waiting.map((line) => line.replace(/\+/g, "")));
  });

  // protects=rows of the wrong width are refused with the counts, by every way rows are sent, with nothing written; fails_when=a row is joined, padded, or lands empty with "applied"
  it.each([
    ["a table sent to its name", table(pipe(H, ["Licence", "1,150", "a year"])), "¶1", 2, 3],
    [
      "rows after a cell, one a cell too many",
      (named: (name: string) => number): NamedChange[] => [
        {
          kind: "add",
          after: named("¶9"),
          text: "| Staff | 11 people |\n| Tablets | 40 | leased |",
        },
      ],
      "¶9+",
      2,
      3,
    ],
    [
      "a row after a cell a cell short",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "add", after: named("¶9"), text: "| Staff |" },
      ],
      "¶9+",
      2,
      1,
    ],
    [
      "rows for a cell's own row",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶9"), text: "| Budget | 48,000 | spent |" },
      ],
      "¶9",
      2,
      3,
    ],
    [
      "a table under the same heading row after a cell",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "add", after: named("¶9"), text: pipe(H, ["Staff", "11", "people"]) },
      ],
      "¶9+",
      2,
      3,
    ],
  ])("refuses rows of the wrong width in %s", (_, changes, name, expected, sent) => {
    const { refused, before, blocks } = proposed(HELD, changes);
    expect(refused).toMatchObject({
      key: "agents.propose.tableWidth",
      paragraph: name,
      values: { expected, sent },
    });
    expect(blocks.toJSON()).toBe(before);
  });

  // protects=rows sent alone as a cell's rewrite stand in for that cell's row, its cells' footnotes and Citations kept; fails_when=they land as a paragraph of pipes in the cell
  it("puts rows sent to a cell in place of its row", () => {
    const { refused, waiting, accepted } = proposed(HELD, (named) => [
      {
        kind: "rewrite",
        at: named("¶9"),
        text: "| Budget | £48,000 [kept:2] |\n| Staff | 11 people |",
      },
    ]);
    expect(refused).toBeNull();
    expect(waiting.slice(3, 6)).toEqual([
      PAYBACK,
      "| Budget | ~£48,000 ‹c3› |",
      "+| Staff | 11 people |",
    ]);
    expect(accepted.slice(3, 6)).toEqual([
      PAYBACK,
      "| Budget | £48,000 ‹c3› |",
      "| Staff | 11 people |",
    ]);
  });

  // protects=a handle that isn't the table's, comes twice, or belongs to another cell sent to a cell's name is refused in words that name it, by every way a table is changed; fails_when=it lands as the text [note:7], or a footnote is copied into a second cell
  it.each([
    [
      "a table with a footnote it doesn't hold",
      table(pipe(H, L, P, ["Budget", "48,000[note:7] [kept:2]"])),
      "¶1",
      "[note:7]",
    ],
    [
      "a table with one footnote in two cells",
      table(pipe(H, L, P, ["Budget", "48,000[note:1] [kept:2]"])),
      "¶1",
      "[note:1]",
    ],
    [
      "a cell given another cell's footnote",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶9"), text: "48,000[note:2] [kept:2]" },
      ],
      "¶9",
      "[note:2]",
    ],
    [
      "a row after a cell with a footnote another cell keeps",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "add", after: named("¶9"), text: "| Staff | 11 people[note:2] |" },
      ],
      "¶9+",
      "[note:2]",
    ],
    [
      "a row after a cell with a Citation the table doesn't hold",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "add", after: named("¶9"), text: "| Staff | 11 people [kept:9] |" },
      ],
      "¶9+",
      "[kept:9]",
    ],
  ])("refuses %s, naming the handle", (_, changes, name, handle) => {
    const { refused, before, blocks } = proposed(HELD, changes);
    expect(refused).toMatchObject({
      key: "agents.propose.tableHandle",
      paragraph: name,
      values: { handle },
    });
    expect(blocks.toJSON()).toBe(before);
  });

  // protects=a cell of a table, row or column this run took out reads as gone, and a change that names it from an earlier reading is refused in words with nothing written, the run's change left whole; fails_when=the change takes the run's change off the whole table and empties the cell, brings the row back, or answers applied
  it.each([
    ["a cell's words taken out, in a table", ["¶2"], ["¶9", "¶10"], "remove"],
    ["a cell rewritten, in a table", ["¶2"], ["¶3"], "rewrite"],
    ["rows after a cell, in a table", ["¶2"], ["¶10"], "add"],
    ["a cell rewritten, in a row", ["¶5", "¶6"], ["¶5"], "rewrite"],
    ["a cell's words taken out, in a column", ["¶4", "¶6", "¶8", "¶10"], ["¶8"], "remove"],
  ] as const)("refuses %s the run took out", (_, out, named, kind) => {
    const { doc, blocks } = noteOf(FIGURES);
    const words = { ...WORDS, yours: "✓", yoursRemoved: "✗" };
    const write = (read: NamedNote, request: string, changes: NamedChange[], own: Set<string>) =>
      doc.transact(() =>
        proposeNamed(blocks, read, changes, {
          ...optionsWith(() => `id-${++ids}`),
          request,
          own,
        }),
      );
    const first = namedNote(blocks, words);
    write(
      first,
      "r1",
      out.map((name) => ({ kind: "remove", at: nameAt(first, name) })),
      new Set(),
    );
    const read = namedNote(blocks, words, { ownPending: new Set(["r1"]) });
    for (const name of named) expect(read.text).not.toMatch(new RegExp(`${name}(?!\\d)`));
    const waiting = shape(blocks);
    const changes = named.map((name): NamedChange => {
      const at = nameAt(read, name);
      if (kind === "remove") return { kind, at };
      if (kind === "add") return { kind, after: at, text: "| Staff | 11 |" };
      return { kind, at, text: "Spend" };
    });
    expect(() => write(read, "r2", changes, new Set(["r1"]))).toThrow(
      expect.objectContaining({ key: "agents.propose.tableGone", paragraph: named[0] }),
    );
    expect(shape(blocks)).toEqual(waiting);
  });

  // protects=a table sent to the name of a table this run took out gets the rows sent in place of its own, in the same table with its id, as one change, and Accept leaves one table as sent with its Citations; fails_when=its rows are written into the table still taken out, whose change then can't be accepted, a second table is left, or the table gets a new id
  it("writes a table sent to the name of one the run took out as its rows anew", () => {
    const { doc, blocks } = noteOf(FIGURES);
    const words = { ...WORDS, yours: "✓", yoursRemoved: "✗" };
    const write = (read: NamedNote, request: string, changes: NamedChange[], own: Set<string>) =>
      doc.transact(() =>
        proposeNamed(blocks, read, changes, {
          ...optionsWith(() => `id-${++ids}`),
          request,
          own,
        }),
      );
    const first = namedNote(blocks, words);
    write(first, "r1", [{ kind: "remove", at: nameAt(first, "¶2") }], new Set());
    const read = namedNote(blocks, words, { ownPending: new Set(["r1"]) });
    write(read, "r2", [{ kind: "rewrite", at: nameAt(read, "¶2"), text: SENT }], new Set(["r1"]));
    const kept = [
      "| Item | Figure |",
      "| Licence | 1,150 a year ‹c1› |",
      "| Payback | 14 months ‹c2› |",
    ];
    const marked = (sign: string) => (line: string) => `${sign}${line}`;
    expect(shape(blocks)).toEqual([
      "heading: Key figures",
      "table",
      ...[...kept, "| Budget | 48,000 |"].map(marked("-")),
      ...[...kept, "| Budget | £48,000 |", "| Staff | 11 people ‹new› |"].map(marked("+")),
      "paragraph: The rollout starts in January.",
    ]);
    expect(pendingProposals(blocks).filter((each) => each.request === "r2")).toHaveLength(1);
    doc.transact(() => decideProposals(blocks, () => true, "accept"));
    expect(pendingProposals(blocks)).toEqual([]);
    expect((blocks.get(1) as Y.XmlElement).getAttribute("id")).toBe("t1");
    expect(shape(blocks)).toEqual([
      "heading: Key figures",
      "table",
      ...kept,
      "| Budget | £48,000 |",
      "| Staff | 11 people ‹new› |",
      "paragraph: The rollout starts in January.",
    ]);
  });

  // protects=words sent to the name of a table this run took out stand in its place, and its name taken out again keeps it out; fails_when=the table comes back, or a change is left that Accept can't take
  it.each([
    ["words", { kind: "rewrite", text: "No figures yet." }, ["+paragraph: No figures yet."]],
    ["its removal", { kind: "remove" }, []],
  ] as const)("keeps a table the run took out out, with %s sent to its name", (_, sent, added) => {
    const { doc, blocks } = noteOf(FIGURES);
    const words = { ...WORDS, yours: "✓", yoursRemoved: "✗" };
    const write = (read: NamedNote, request: string, changes: NamedChange[], own: Set<string>) =>
      doc.transact(() =>
        proposeNamed(blocks, read, changes, {
          ...optionsWith(() => `id-${++ids}`),
          request,
          own,
        }),
      );
    const first = namedNote(blocks, words);
    write(first, "r1", [{ kind: "remove", at: nameAt(first, "¶2") }], new Set());
    const read = namedNote(blocks, words, { ownPending: new Set(["r1"]) });
    const at = nameAt(read, "¶2");
    write(
      read,
      "r2",
      [sent.kind === "remove" ? { kind: "remove", at } : { kind: "rewrite", at, text: sent.text }],
      new Set(["r1"]),
    );
    const table = shape(blocks).slice(1, 6);
    expect(table[0]).toBe("-table");
    expect(shape(blocks).slice(6)).toEqual([...added, "paragraph: The rollout starts in January."]);
    doc.transact(() => decideProposals(blocks, () => true, "accept"));
    expect(pendingProposals(blocks)).toEqual([]);
    expect(shape(blocks)).toEqual([
      "heading: Key figures",
      ...added.map((line) => line.slice(1)),
      "paragraph: The rollout starts in January.",
    ]);
  });

  // protects=Reject puts the table back exactly as it was, and Undo of an Accept puts back exactly what was waiting, for a row, a column and a cell added, taken out or moved; fails_when=a footnote, Citation or check is not back where it was
  it.each([
    ["a row added", table(pipe(H, L, P, B, ["Staff", "11 people"]))],
    ["a row taken out", table(pipe(H, L, B))],
    ["rows moved", table(pipe(H, B, L, P))],
    [
      "a column added",
      table(pipe(["Item", "Figure", "Source"], [...L, "Finance"], [...P, ""], [...B, "North"])),
    ],
    ["a column taken out", table(pipe([H[1]], [L[1]], [P[1]], [B[1]]))],
    ["a cell changed", table(pipe(H, L, ["Payback", "15 months[note:2]"], B))],
    [
      "a footnote moved",
      table(
        pipe(H, ["Licence", "1,150 a year [cite:moona001]"], P, [
          "Budget",
          "48,000[note:1] [kept:2]",
        ]),
      ),
    ],
    ["the table rebuilt", table(pipe([H[1]], [L[1]], [P[1]], [B[1]], ["11 people"]))],
  ])("takes back %s exactly, by Reject and by Undo", (_, changes) => {
    const { doc, blocks } = noteOf(HELD);
    const before = blocks.toJSON();
    const read = namedNote(blocks, WORDS);
    doc.transact(() =>
      proposeNamed(
        blocks,
        read,
        changes((name) => nameAt(read, name)),
        optionsWith(() => `id-${++ids}`),
      ),
    );
    const waiting = blocks.toJSON();
    expect(waiting).not.toBe(before);
    const undo = new Y.UndoManager(blocks, { trackedOrigins: new Set(["user"]) });
    doc.transact(() => decideProposals(blocks, () => true, "accept"), "user");
    expect(pendingProposals(blocks)).toHaveLength(0);
    undo.undo();
    expect(blocks.toJSON()).toBe(waiting);
    doc.transact(() => decideProposals(blocks, () => true, "reject"), "user");
    expect(blocks.toJSON()).toBe(before);
  });

  // protects=a change built on an older reading of a table sees the User's later words in any of its cells, and not words outside it; fails_when=the table's reading stays the same when a cell changes
  it("reads the User's words in a table's cells as the table's", () => {
    const { doc, blocks } = noteOf(HELD);
    const kept = () => settledOf(blocks, "pairing", () => true).kept.get("t4");
    const first = kept();
    expect(first?.users).toContain("Payback");
    const outside = blocks.get(1) as Y.XmlElement;
    doc.transact(() => (outside.get(0) as Y.XmlText).insert(0, "Still: "));
    expect(kept()).toEqual(first);
    const budget = ((blocks.get(0) as Y.XmlElement).get(3) as Y.XmlElement).get(0) as Y.XmlElement;
    doc.transact(() => ((budget.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, "About "));
    expect(kept()?.users).not.toBe(first?.users);
  });

  // protects=a table too large to pair row by row when most rows change is refused in words, while one row changed in it is one change; fails_when=pairing runs past its bound or pairs rows by place
  it("refuses a table too large to pair when most of its rows change", () => {
    const big: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t7" },
        content: [
          row("tableHeader", ["Store"], ["Waste"]),
          ...Array.from({ length: 1001 }, (_, at) =>
            row("tableCell", [`Store ${at + 1}`], [`${at}`]),
          ),
        ],
      },
    ];
    const rows = (changed: (at: number) => boolean) =>
      pipe(
        ["Store", "Waste"],
        ...Array.from({ length: 1001 }, (_, at) => [
          `Store ${at + 1}`,
          changed(at) ? `${at} kg` : `${at}`,
        ]),
      );
    const all = proposed(big, table(rows(() => true)));
    expect(all.refused).toMatchObject({ key: "agents.propose.tableLarge", paragraph: "¶1" });
    expect(all.blocks.toJSON()).toBe(all.before);
    expect(proposed(big, table(rows((at) => at === 500))).proposals).toBe(1);
  }, 60_000);

  // protects=table markup inside inline code or a code block is words, not table rows, so a line with it after a paragraph is written as it was sent; fails_when=it is refused as rows outside a table
  it("writes table markup in code as words", () => {
    for (const text of [
      "Write `<td>` for each cell.",
      "A row under its heading is `| --- | --- |`.",
      "```\n| a | b |\n```",
    ]) {
      const { refused, proposals } = proposed(HELD, (named) => [
        { kind: "add", after: named("¶10"), text },
      ]);
      expect(refused, text).toBeNull();
      expect(proposals, text).toBe(1);
    }
  });

  // protects=the way out given for words sent to a table's name right after another table names that table, and the words sent there land between the two (#4033); fails_when=the refusal names the cell before, where the words would land inside the first table
  it("names the table before as the place for words before a table", () => {
    const two: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t9" },
        content: [row("tableHeader", ["A"], ["B"]), row("tableCell", ["1"], ["2"])],
      },
      {
        type: "table",
        attrs: { id: "t10" },
        content: [row("tableHeader", ["C"], ["D"]), row("tableCell", ["3"], ["4"])],
      },
    ];
    const words = proposed(two, (named) => [
      { kind: "rewrite", at: named("¶6"), text: "The second table." },
    ]);
    expect(words.refused).toMatchObject({ values: { rows: 2, before: "¶1+" } });
    expect(
      proposed(two, (named) => [{ kind: "add", after: named("¶1"), text: "The second table." }])
        .accepted,
    ).toEqual([
      "table",
      "| A | B |",
      "| 1 | 2 |",
      "paragraph: The second table.",
      "table",
      "| C | D |",
      "| 3 | 4 |",
    ]);
  });

  // protects=words alone sent to the name of a table inside a list item are refused as at the top, with the name before it to add them by (#4033); fails_when=the words take the table's place in the list item
  it("refuses words alone sent to the name of a table in a list item", () => {
    const listed: JSONContent[] = [
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              paragraph("Figures:"),
              {
                type: "table",
                attrs: { id: "t8" },
                content: [row("tableHeader", ["A"], ["B"]), row("tableCell", ["1"], ["2"])],
              },
            ],
          },
        ],
      },
      paragraph("After."),
    ];
    const words = proposed(listed, (named) => [
      { kind: "rewrite", at: named("¶2"), text: "No figures yet." },
    ]);
    expect(words.refused).toMatchObject({
      key: "agents.propose.tableWordsWithTable",
      paragraph: "¶2",
      values: { rows: 2 },
    });
    expect(words.blocks.toJSON()).toEqual(words.before);
    const sent = proposed(listed, (named) => [
      {
        kind: "rewrite",
        at: named("¶2"),
        text: `No figures yet.\n\n${pipe(["A", "B"], ["1", "2"])}`,
      },
    ]);
    expect(sent.refused).toBeNull();
    const [list] = sent.blocks.toArray();
    const item = list instanceof Y.XmlElement ? list.get(0) : null;
    expect(
      (item instanceof Y.XmlElement ? item.toArray() : []).map((each) =>
        each instanceof Y.XmlElement ? `${each.nodeName}: ${cellWords(each)}` : "",
      ),
    ).toEqual(["paragraph: Figures:", "paragraph: No figures yet.", "table: AB12"]);
    expect(sent.accepted.at(-1)).toBe("paragraph: After.");
  });

  // protects=words before a table that starts a tab are offered the way that lands there, in that tab, and land there sent that way (#4033); fails_when=the way out names the paragraph before, whose additions land at the end of the tab before
  it("lands words before a table that starts a tab in that tab", () => {
    const tabbed: JSONContent[] = [
      paragraph("Intro."),
      { type: NOTE_TAB_NODE, attrs: { id: "tab-2", [NOTE_TAB_TITLE_ATTRIBUTE]: "Figures" } },
      {
        type: "table",
        attrs: { id: "t12" },
        content: [row("tableHeader", ["A"], ["B"]), row("tableCell", ["1"], ["2"])],
      },
    ];
    const words = proposed(tabbed, (named) => [
      { kind: "rewrite", at: named("¶2"), text: "No figures yet." },
    ]);
    expect(words.refused).toMatchObject({
      key: "agents.propose.tableWordsWithTable",
      paragraph: "¶2",
      values: { rows: 2 },
    });
    expect(words.blocks.toJSON()).toEqual(words.before);
    const sent = proposed(tabbed, (named) => [
      {
        kind: "rewrite",
        at: named("¶2"),
        text: `No figures yet.\n\n${pipe(["A", "B"], ["1", "2"])}`,
      },
    ]);
    expect(sent.refused).toBeNull();
    expect(sent.accepted).toEqual([
      "paragraph: Intro.",
      `${NOTE_TAB_NODE}: `,
      "paragraph: No figures yet.",
      "table",
      "| A | B |",
      "| 1 | 2 |",
    ]);
  });
});

const fig = (id: string, shown: string, value: number): JSONContent => ({
  type: CALCULATED_FIGURE_NODE,
  attrs: { id, figure: { id: `fig-${id}`, value, shown }, analysisId: "analysis-1" },
});

/** Shares: a table whose figures are calculated, alone in their cells, and a paragraph with one. */
const SHARES: JSONContent[] = [
  {
    type: "table",
    attrs: { id: "t7" },
    content: [
      row("tableHeader", ["Item"], ["Share"]),
      row("tableCell", ["Licence"], [fig("f1", "12%", 0.12)]),
      row("tableCell", ["Payback"], [fig("f2", "7%", 0.07)]),
    ],
  },
  paragraph("Their range is ", fig("f3", "7 m", 7), "."),
];
const F1 = "[figure:1 12%]";
const F2 = "[figure:2 7%]";

/** Each calculated figure the Note holds, by its id: its attributes and the table it is in. */
function figuresIn(blocks: Y.XmlFragment): Map<string, { attrs: unknown; table: unknown }[]> {
  const found = new Map<string, { attrs: unknown; table: unknown }[]>();
  const visit = (node: Y.XmlElement | Y.XmlFragment, table: unknown) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === CALCULATED_FIGURE_NODE) {
        const id = String(child.getAttribute("id"));
        const { [PROPOSAL_ATTRIBUTE]: _, ...attrs } = child.getAttributes();
        found.set(id, [...(found.get(id) ?? []), { attrs, table }]);
      }
      visit(child, child.nodeName === "table" ? child.getAttribute("id") : table);
    }
  };
  visit(blocks, null);
  return found;
}

describe("calculated figures an outside agent's change reads and keeps (#3958)", () => {
  const before = figuresIn(noteOf(SHARES).blocks);

  // protects=read_mind gives a calculated figure a handle with the figure it shows, in a table numbered across it and in a paragraph by its own, so a cell that holds one never reads as empty; fails_when=the figure reads as nothing and its cell as empty
  it("reads a calculated figure as a handle with the figure it shows", () => {
    expect(namedNote(noteOf(SHARES).blocks, WORDS).text).toBe(
      [
        "¶1",
        "| ¶2 Item | ¶3 Share |",
        "| --- | --- |",
        "| ¶4 Licence | ¶5 [figure:1 12%] |",
        "| ¶6 Payback | ¶7 [figure:2 7%] |",
        "",
        "¶8 Their range is [figure:1 7 m].",
      ].join("\n"),
    );
  });

  // protects=a figure sent back by its handle stays the figure it was, under its id with its Analysis and value, wherever its cell goes: a table sent with words before it, with a column added and a row taken out, with its rows moved, with words written into its cell, and a paragraph rewritten; fails_when=the figure is lost, turns into words, is doubled or gets a new id
  it.each([
    [
      "with words before it",
      table(`Shares below.\n\n${pipe(["Item", "Share"], ["Licence", F1], ["Payback", F2])}`),
      [
        "paragraph: Shares below.",
        "table",
        "| Item | Share |",
        "| Licence | ‹=f1› |",
        "| Payback | ‹=f2› |",
      ],
    ],
    [
      "with a column added and a row taken out",
      table(pipe(["Item", "Share", "Year"], ["Payback", F2, "2025"])),
      ["table", "| Item | Share | Year |", "| Payback | ‹=f2› | 2025 |"],
    ],
    [
      "with its rows moved",
      table(pipe(["Item", "Share"], ["Payback", F2], ["Licence", F1])),
      ["table", "| Item | Share |", "| Payback | ‹=f2› |", "| Licence | ‹=f1› |"],
    ],
    [
      "with its rows moved and a column added",
      table(pipe(["Item", "Share", "Year"], ["Payback", F2, "2025"], ["Licence", F1, "2024"])),
      [
        "table",
        "| Item | Share | Year |",
        "| Payback | ‹=f2› | 2025 |",
        "| Licence | ‹=f1› | 2024 |",
      ],
    ],
    [
      "with words written into its cell",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶5"), text: `about ${F1}` },
      ],
      ["table", "| Item | Share |", "| Licence | about ‹=f1› |", "| Payback | ‹=f2› |"],
    ],
  ])("keeps a table's figures by handle %s", (_, changes, accepted) => {
    const result = proposed(SHARES, changes);
    expect(result.refused).toBeNull();
    expect(result.accepted).toEqual([...accepted, "paragraph: Their range is ‹=f3›."]);
    for (const [id, kept] of figuresIn(result.blocks)) {
      expect(kept, id).toEqual(before.get(id));
    }
  });

  // protects=a paragraph's rewrite keeps its figure by handle, under its id; fails_when=the rewrite drops the figure or writes it as words
  it("keeps a paragraph's figure by handle in its rewrite", () => {
    const result = proposed(SHARES, (named) => [
      { kind: "rewrite", at: named("¶8"), text: "Their range is [figure:1 7 m] at most." },
    ]);
    expect(result.refused).toBeNull();
    expect(result.accepted.at(-1)).toBe("paragraph: Their range is ‹=f3› at most.");
    expect(figuresIn(result.blocks)).toEqual(before);
  });

  // protects=a figure written out as words in place of its handle is refused in words that give the handle, with nothing written, in a cell, a table sent whole and a paragraph; fails_when=the figure is taken out and its words stand there uncalculated, answered applied
  it.each([
    [
      "a table sent whole",
      table(`Shares below.\n\n${pipe(["Item", "Share"], ["Licence", "12%"], ["Payback", F2])}`),
      { figure: "12%", handle: F1 },
    ],
    [
      "a cell",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶5"), text: "12%" },
      ],
      { figure: "12%", handle: "[figure:1 12%]" },
    ],
    [
      "a paragraph",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶8"), text: "Their range is 7 m at most." },
      ],
      { figure: "7 m", handle: "[figure:1 7 m]" },
    ],
  ])("refuses a figure written as words in %s", (_, changes, values) => {
    const result = proposed(SHARES, changes);
    expect(result.refused).toMatchObject({ key: "agents.propose.figureWords", values });
    expect(result.blocks.toJSON()).toBe(result.before);
  });

  // protects=words alone sent to the name of a table that holds figures are refused as any table's name refuses them, with nothing written and every figure kept (#4033); fails_when=the words take the table's place and its figures go with its rows
  it("refuses words alone sent to the name of a table that holds figures", () => {
    const result = proposed(SHARES, table("Licence is 12% and payback 7%."));
    expect(result.refused).toMatchObject({ key: "agents.propose.tableWords" });
    expect(result.blocks.toJSON()).toBe(result.before);
    expect(figuresIn(result.blocks)).toEqual(before);
  });

  // protects=a figure's handle the table or paragraph doesn't number, or sent twice, is refused with nothing written, in words that name a calculated figure; fails_when=it is written as words or the figure is doubled, or the words call it a footnote or Citation
  it.each([
    [
      "twice in a table",
      table(pipe(["Item", "Share"], ["Licence", F1], ["Payback", F1])),
      "tableFigureHandle",
    ],
    [
      "unknown in a table",
      table(pipe(["Item", "Share"], ["Licence", F1], ["Payback", "[figure:9 3%]"])),
      "tableFigureHandle",
    ],
    [
      "twice in a paragraph",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶8"), text: "[figure:1 7 m] or [figure:1 7 m]." },
      ],
      "figureHandle",
    ],
    [
      "unknown in a paragraph",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶8"), text: "Their range is [figure:2 1 m]." },
      ],
      "figureHandle",
    ],
  ] as const)("refuses a figure's handle %s", (_, changes, key) => {
    const result = proposed(SHARES, changes);
    expect(result.refused).toMatchObject({ key: `agents.propose.${key}` });
    expect(result.blocks.toJSON()).toBe(result.before);
  });

  // protects=a figure's handle that shows another figure than the one its number names is refused with nothing written, in words that give the handle as read_mind gave it, in a table sent whole, a cell and a paragraph; fails_when=the figure is kept under a handle whose words say it is something else, answered applied
  it.each([
    [
      "a table sent whole",
      table(pipe(["Item", "Share"], ["Licence", "[figure:1 20%]"], ["Payback", F2])),
      { handle: "[figure:1 20%]", kept: F1 },
    ],
    [
      "a cell",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶5"), text: "[figure:1 20%]" },
      ],
      { handle: "[figure:1 20%]", kept: F1 },
    ],
    [
      "a paragraph",
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶8"), text: "Their range is [figure:1 9 m] at most." },
      ],
      { handle: "[figure:1 9 m]", kept: "[figure:1 7 m]" },
    ],
  ])("refuses a figure's handle showing another figure in %s", (_, changes, values) => {
    const result = proposed(SHARES, changes);
    expect(result.refused).toMatchObject({ key: "agents.propose.figureShown", values });
    expect(result.blocks.toJSON()).toBe(result.before);
  });

  // protects=a figure's handle sent with the figure it shows, or with its number alone, keeps the figure; fails_when=a handle as read_mind gave it, or without its figure, is refused
  it.each([
    ["as read", "Their range is [figure:1 7 m] at most."],
    ["by its number alone", "Their range is [figure:1] at most."],
  ])("keeps a paragraph's figure by its handle %s", (_, text) => {
    const result = proposed(SHARES, (named) => [{ kind: "rewrite", at: named("¶8"), text }]);
    expect(result.refused).toBeNull();
    expect(figuresIn(result.blocks).get("f3")).toHaveLength(1);
  });
});

const BINDING = { id: "analysis-2", table: { name: "tonnes", label: "Tonnes" } };
const looked = (type: "tableHeader" | "tableCell", text: string, align: string | null) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: [140], align, wordLook: `look-${type}` },
  content: [
    {
      type: "paragraph",
      attrs: { id: `p-${++made}`, wordLook: "look-cell-text" },
      content: [{ type: "text", text }],
    },
  ],
});
/** Tonnes: a table with a Word look and an Analysis's binding, its figures right-aligned, and a chart drawn from it. */
function tonnes(): JSONContent[] {
  const table: JSONContent = {
    type: "table",
    attrs: { id: "t9", wordLook: "look-table", analysisTable: BINDING },
    content: [
      {
        type: "tableRow",
        content: [looked("tableHeader", "Year", null), looked("tableHeader", "Tonnes", "right")],
      },
      {
        type: "tableRow",
        content: [looked("tableCell", "2024", null), looked("tableCell", "120", "right")],
      },
      {
        type: "tableRow",
        content: [looked("tableCell", "2025", null), looked("tableCell", "140", "right")],
      },
    ],
  };
  const chart = chartFromTable(gridOfTable(table as NodeJSON), {
    blockId: "t9",
    title: "Tonnes",
    language: "en",
  });
  if (!chart) throw new Error("The table made no chart.");
  return [table, { type: CHART_NODE, attrs: { id: "chart-1", ...chart } }];
}
const VISUALS: NoteVisuals = {
  pictures: new Map(),
  language: "en",
  notFound: "[quote not found]",
  line: () => "",
  newId: () => `v-${++ids}`,
};

/** The agent's change to Tonnes, its proposals waiting, with charts drawn again. */
function tonnesWith(text: string) {
  const { doc, blocks } = noteOf(tonnes());
  const read = namedNote(blocks, WORDS);
  let refused: unknown = null;
  doc.transact(() => {
    try {
      proposeNamed(blocks, read, [{ kind: "rewrite", at: nameAt(read, "¶1"), text }], {
        ...optionsWith(() => `id-${++ids}`),
        visuals: VISUALS,
      });
    } catch (error) {
      if (!(error instanceof ChangeRefused)) throw error;
      refused = error;
    }
  });
  return { doc, blocks, refused, before: tonnes() };
}
const tableOf = (blocks: Y.XmlFragment) =>
  blocks
    .toArray()
    .find(
      (each): each is Y.XmlElement => each instanceof Y.XmlElement && each.nodeName === "table",
    );
const chartsOf = (blocks: Y.XmlFragment) =>
  blocks
    .toArray()
    .filter(
      (each): each is Y.XmlElement => each instanceof Y.XmlElement && each.nodeName === CHART_NODE,
    );
const THREE_ROWS = pipe(["Year", "Tonnes"], ["2024", "120"], ["2025", "140"], ["2026", "160"]);

describe("a table an outside agent reshapes stays the same table (#3958)", () => {
  // protects=a table sent with words before it and a row added is changed inside the table it was, its id, Word look and Analysis binding kept, its chart still finding it: the chart's redraw waits and is accepted with the table's change, and a cell the User changes after makes the chart offer Update; fails_when=the table is replaced by one with a new id or without its look or binding, or the chart can no longer tell its table changed
  it("keeps a reshaped table's id, look and binding, and its chart's Update", () => {
    const { doc, blocks, refused } = tonnesWith(`Tonnes by year:\n\n${THREE_ROWS}`);
    expect(refused).toBeNull();
    const table = tableOf(blocks);
    expect(table?.getAttribute("id")).toBe("t9");
    expect(table?.getAttribute("wordLook")).toBe("look-table");
    expect(table?.getAttribute("analysisTable")).toEqual(BINDING);
    const redraw = chartsOf(blocks).flatMap((chart) => {
      const proposal = readProposalAttribute(chart.getAttribute(PROPOSAL_ATTRIBUTE));
      return proposal?.kind === "insert" ? [proposal.id] : [];
    });
    expect(redraw).toHaveLength(1);
    let accepted: string[] = [];
    doc.transact(() => {
      accepted = decideProposals(blocks, (each) => !redraw.includes(each.id), "accept").map(
        (each) => each.id,
      );
    });
    expect(accepted).toEqual(expect.arrayContaining(redraw));
    const [chart] = chartsOf(blocks);
    const grid = () => gridOfTable(nodeOf(tableOf(blocks) as Y.XmlElement));
    const update = () => redrawnData(grid(), readChart(chart?.getAttributes() ?? {}), "en");
    expect(chartsOf(blocks)).toHaveLength(1);
    expect(update()).toBeNull();
    const textOf = (parent: Y.XmlElement | Y.XmlFragment, words: string): Y.XmlText | null => {
      for (const child of parent.toArray()) {
        if (child instanceof Y.XmlText && child.toString() === words) return child;
        const found = child instanceof Y.XmlElement ? textOf(child, words) : null;
        if (found) return found;
      }
      return null;
    };
    doc.transact(() => {
      const typed = textOf(blocks, "140");
      typed?.delete(0, 3);
      typed?.insert(0, "150");
    });
    expect(update()).not.toBeNull();
    expect(tableOf(blocks)?.getAttribute("id")).toBe("t9");
  });

  // protects=a cell the User changes in a table kept while the agent's reshape of it and its chart's redraw wait leaves the chart, once all is accepted, saying its table changed with Update, as the redraw was drawn from the table as the change left it (#3958); fails_when=the accepted chart draws the old figure with nothing to tell the User
  it("offers the chart's Update when the User changes a kept cell before its redraw is accepted", () => {
    const { doc, blocks } = tonnesWith(`Tonnes by year:\n\n${THREE_ROWS}`);
    const textOf = (parent: Y.XmlElement | Y.XmlFragment, words: string): Y.XmlText | null => {
      for (const child of parent.toArray()) {
        if (child instanceof Y.XmlText && child.toString() === words) return child;
        const found = child instanceof Y.XmlElement ? textOf(child, words) : null;
        if (found) return found;
      }
      return null;
    };
    doc.transact(() => {
      const typed = textOf(blocks, "140");
      typed?.delete(0, 3);
      typed?.insert(0, "150");
    });
    doc.transact(() => decideProposals(blocks, () => true, "accept"));
    expect(pendingProposals(blocks)).toEqual([]);
    const [chart] = chartsOf(blocks);
    const grid = gridOfTable(nodeOf(tableOf(blocks) as Y.XmlElement));
    expect(redrawnData(grid, readChart(chart?.getAttributes() ?? {}), "en")).not.toBeNull();
  });

  // protects=a row added takes its column's look, alignment, width and paragraph look, whatever alignment the agent sent, and the cells kept keep theirs; fails_when=a new cell is left plain, takes the alignment sent, or a kept cell's alignment changes
  it("gives a new row its column's look and alignment", () => {
    const sent = THREE_ROWS.replace("| --- | --- |", "| :---: | :--- |");
    const { doc, blocks, refused } = tonnesWith(sent);
    expect(refused).toBeNull();
    doc.transact(() => decideProposals(blocks, () => true, "accept"));
    const rows = (tableOf(blocks)?.toArray() ?? []) as Y.XmlElement[];
    const looks = rows.map((each) =>
      (each.toArray() as Y.XmlElement[]).map((cell) => {
        const paragraph = cell.get(0) as Y.XmlElement;
        return [
          cell.getAttribute("align") ?? null,
          cell.getAttribute("wordLook"),
          cell.getAttribute("colwidth"),
          paragraph.getAttribute("wordLook"),
        ];
      }),
    );
    const body = [
      [null, "look-tableCell", [140], "look-cell-text"],
      ["right", "look-tableCell", [140], "look-cell-text"],
    ];
    expect(looks).toEqual([
      [
        [null, "look-tableHeader", [140], "look-cell-text"],
        ["right", "look-tableHeader", [140], "look-cell-text"],
      ],
      body,
      body,
      body,
    ]);
  });

  // protects=a table sent back with only its alignment changed is refused in words that say alignment isn't written here, with nothing written; fails_when=it answers applied with nothing changed
  it("refuses a table sent back with only its alignment changed", () => {
    const sent = pipe(["Year", "Tonnes"], ["2024", "120"], ["2025", "140"]).replace(
      "| --- | --- |",
      "| :---: | ---: |",
    );
    const { blocks, refused } = tonnesWith(sent);
    expect(refused).toMatchObject({ key: "agents.propose.tableAlign", paragraph: "¶1" });
    expect(pendingProposals(blocks)).toEqual([]);
  });

  // protects=a heading renamed in the call that adds a row is the heading cell's own change beside the row's, so the User keeps either alone; fails_when=the column is taken out and added again with the row as one change
  it("keeps a heading renamed beside a row added as two changes", () => {
    const sent = pipe(["Year", "Weight"], ["2024", "120"], ["2025", "140"], ["2026", "160"]);
    const { doc, blocks, refused } = tonnesWith(sent);
    expect(refused).toBeNull();
    expect(shape(blocks).slice(0, 5)).toEqual([
      "table",
      "| Year | ~Weight |",
      "| 2024 | 120 |",
      "| 2025 | 140 |",
      "+| 2026 | 160 |",
    ]);
    const heading = pendingProposals(blocks).filter((each) => each.request === REQUEST)[0];
    doc.transact(() => decideProposals(blocks, (each) => each.id === heading?.id, "reject"));
    expect(shape(blocks).slice(0, 5)).toEqual([
      "table",
      "| Year | Tonnes |",
      "| 2024 | 120 |",
      "| 2025 | 140 |",
      "+| 2026 | 160 |",
    ]);
  });
});

const WITH_PIPES =
  "| Year | Tonnes |\n| --- | --- |\n| 2024 | 120 |\n| 2025 | 140 |\n| 2026 | 160 |";
const NO_PIPES = "Year | Tonnes\n--- | ---\n2024 | 120\n2025 | 140\n2026 | 160";
const NO_ALIGN = "| Year | Tonnes |\n| 2024 | 120 |\n| 2025 | 140 |\n| 2026 | 160 |";
const NO_PIPES_NO_ALIGN = "Year | Tonnes\n2024 | 120\n2025 | 140\n2026 | 160";

describe("a table sent to its name in any shape is that table (#3958)", () => {
  const shapes = [
    ["with outer pipes", WITH_PIPES],
    ["without outer pipes", NO_PIPES],
    ["without its alignment row", NO_ALIGN],
    ["without outer pipes or its alignment row", NO_PIPES_NO_ALIGN],
  ] as const;
  const around = [
    ["alone", (table: string) => table, false, false],
    ["with words before", (table: string) => `Tonnes by year:\n\n${table}`, true, false],
    ["with words after", (table: string) => `${table}\n\nRising each year.`, false, true],
    [
      "with words both sides",
      (table: string) => `Tonnes by year:\n\n${table}\n\nRising each year.`,
      true,
      true,
    ],
  ] as const;
  // protects=a table sent to its name with or without outer pipes or its alignment row, alone or with words before, after or both sides, changes in the same table: its id, Word look and Analysis binding kept, the row added in place, words before it before it and words after it after it; fails_when=the table is taken out and a new one written, or replaced by its rows as words
  it.each(
    shapes.flatMap(([shapeName, table]) =>
      around.map(
        ([where, wrap, before, after]) =>
          [`${shapeName}, ${where}`, wrap(table), before, after] as const,
      ),
    ),
  )("changes the table in place when sent %s", (_, text, before, after) => {
    const { blocks, refused } = tonnesWith(text);
    expect(refused).toBeNull();
    const tables = blocks
      .toArray()
      .filter((each) => each instanceof Y.XmlElement && each.nodeName === "table");
    expect(tables).toHaveLength(1);
    const table = tableOf(blocks);
    expect(table?.getAttribute("id")).toBe("t9");
    expect(table?.getAttribute("wordLook")).toBe("look-table");
    expect(table?.getAttribute("analysisTable")).toEqual(BINDING);
    expect(shape(blocks).filter((line) => !line.includes("chart"))).toEqual([
      ...(before ? ["+paragraph: Tonnes by year:"] : []),
      "table",
      "| Year | Tonnes |",
      "| 2024 | 120 |",
      "| 2025 | 140 |",
      "+| 2026 | 160 |",
      ...(after ? ["+paragraph: Rising each year."] : []),
    ]);
  });

  // protects=rows of the table's width sent to its name without its heading row, with or without outer pipes, or its heading row alone, are refused in words with nothing written; fails_when=the table is replaced by those rows written as words, or read as a table with no rows and every row taken out
  it.each([
    ["with outer pipes", "| 2026 | 160 |\n| 2027 | 180 |"],
    ["but its heading row alone", "| Year | Tonnes |"],
    [
      "with its alignment row but not its heading row",
      "| 2024 | 120 |\n| --- | --- |\n| 2025 | 140 |\n| 2026 | 160 |",
    ],
    ["without outer pipes, after words", "Next years:\n\n2026 | 160\n2027 | 180"],
  ])("refuses rows sent to the table's name without its heading row %s", (_, text) => {
    const { blocks, refused } = tonnesWith(text);
    expect(refused).toMatchObject({ key: "agents.propose.table" });
    expect(pendingProposals(blocks)).toEqual([]);
  });
});

describe("of two rows or columns with the same words, the one taken out is the one named (#3958)", () => {
  // protects=two rows with the same words, their Citations and checks their own, the first taken out by its cells' names: the second stays with its own Citation and check; fails_when=the second is taken out and the first's Citation and check stay in its place
  it("takes out the row named, of two with the same words", () => {
    const twins: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t10" },
        content: [
          row("tableHeader", ["Item"], ["Figure"]),
          row("tableCell", ["OK"], ["10 ", cite("moona001", "c5")]),
          row("tableCell", ["OK"], [checked("10"), " ", cite("moona001", "c6")]),
        ],
      },
    ];
    const result = proposed(twins, (named) =>
      ["¶4", "¶5"].map((name): NamedChange => ({ kind: "remove", at: named(name) })),
    );
    expect(result.refused).toBeNull();
    expect(result.accepted).toEqual(["table", "| Item | Figure |", "| OK | «10» ‹c6› |"]);
  });

  // protects=two columns with the same words, the first taken out by its cells' names: the second stays with its own Citation and check; fails_when=the second column is taken out
  it("takes out the column named, of two with the same words", () => {
    const twins: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t11" },
        content: [
          row("tableHeader", ["Item"], ["Q"], ["Q"]),
          row(
            "tableCell",
            ["Licence"],
            ["10 ", cite("moona001", "c5")],
            [checked("10"), " ", cite("moona001", "c6")],
          ),
        ],
      },
    ];
    const result = proposed(twins, (named) =>
      ["¶3", "¶6"].map((name): NamedChange => ({ kind: "remove", at: named(name) })),
    );
    expect(result.refused).toBeNull();
    expect(result.accepted).toEqual(["table", "| Item | Q |", "| Licence | «10» ‹c6› |"]);
  });
});

describe("a row the User adds while a column's change waits (#3958)", () => {
  const userRow = (...words: string[]) =>
    createElement({
      type: "tableRow",
      content: words.map((each) => ({
        type: "tableCell",
        attrs: { colspan: 1, rowspan: 1 },
        content: [
          each === ""
            ? { type: "paragraph" }
            : { type: "paragraph", content: [{ type: "text", text: each }] },
        ],
      })),
    });
  const rowsOf = (blocks: Y.XmlFragment) =>
    ((tableOf(blocks)?.toArray() ?? []) as Y.XmlElement[]).map((row) =>
      (row.toArray() as Y.XmlElement[]).map((cell) => plainText(cell)),
    );
  const TAKEN_OUT = "| Year |\n| --- |\n| 2024 |\n| 2025 |";
  const PUT_IN =
    "| Year | Tonnes | Note |\n| --- | --- | --- |\n| 2024 | 120 | a |\n| 2025 | 140 | b |";
  const MOVED = "| Tonnes | Year |\n| --- | --- |\n| 120 | 2024 |\n| 140 | 2025 |";
  const TOGETHER = "| Year |\n| --- |\n| 2024 |\n| 2025 |\n| 2026 |";
  const WAITING = [
    ["Year", "Tonnes"],
    ["2024", "120"],
    ["2025", "140"],
  ];
  const MOVING = [
    ["Year", "Tonnes", "Year"],
    ["2024", "120", "2024"],
    ["2025", "140", "2025"],
  ];
  // protects=deciding a column's change in a Note that isn't open treats a row the User added as the editor does: an Accept that would take out a cell the User filled is refused as out of date and a Reject keeps every typed value; an empty cell in the column's place goes with the column; a Reject of a column put in takes the User's cell in it with the column, as the editor draws it; every row stays as wide as the others; fails_when=an Accept deletes a value the User typed, or the User's row is left a cell wider with its values under other headings
  it.each([
    [
      "a column taken out, a filled cell in its place",
      TAKEN_OUT,
      ["u0", "u1"],
      [...WAITING, ["u0", "u1"]],
      [...WAITING, ["u0", "u1"]],
      true,
    ],
    [
      "a column taken out, an empty cell in its place",
      TAKEN_OUT,
      ["u0", ""],
      [["Year"], ["2024"], ["2025"], ["u0"]],
      [...WAITING, ["u0", ""]],
      false,
    ],
    [
      "a row and a column taken out, a filled cell in its place",
      TOGETHER,
      ["u0", "u1"],
      [...WAITING, ["2026", ""], ["u0", "u1"]],
      [...WAITING, ["u0", "u1"]],
      true,
    ],
    [
      "a row and a column taken out, an empty cell in its place",
      TOGETHER,
      ["u0", ""],
      [["Year"], ["2024"], ["2025"], ["2026"], ["u0"]],
      [...WAITING, ["u0", ""]],
      false,
    ],
    [
      "a column moved, filled cells in both its places",
      MOVED,
      ["u0", "u1", "u2"],
      [...MOVING, ["u0", "u1", "u2"]],
      [...WAITING.map((r) => [...r, ""]), ["u0", "u1", "u2"]],
      true,
    ],
    [
      "a column moved, empty cells in its places",
      MOVED,
      ["", "u1", ""],
      [
        ["Tonnes", "Year"],
        ["120", "2024"],
        ["140", "2025"],
        ["u1", ""],
      ],
      [...WAITING, ["", "u1"]],
      false,
    ],
    [
      "a column put in, a filled cell in its place",
      PUT_IN,
      ["u0", "u1", "u2"],
      [
        ["Year", "Tonnes", "Note"],
        ["2024", "120", "a"],
        ["2025", "140", "b"],
        ["u0", "u1", "u2"],
      ],
      [...WAITING.map((r) => [...r, ""]), ["u0", "u1", "u2"]],
      false,
    ],
    [
      "a column put in, an empty cell in its place",
      PUT_IN,
      ["u0", "u1", ""],
      [
        ["Year", "Tonnes", "Note"],
        ["2024", "120", "a"],
        ["2025", "140", "b"],
        ["u0", "u1", ""],
      ],
      [...WAITING, ["u0", "u1"]],
      false,
    ],
  ] as const)("decides %s", (_, sent, words, accepted, rejected, refused) => {
    for (const [outcome, rows] of [
      ["accept", accepted],
      ["reject", rejected],
    ] as const) {
      const { doc, blocks, refused: notWritten } = tonnesWith(sent);
      expect(notWritten).toBeNull();
      doc.transact(() => tableOf(blocks)?.push([userRow(...words)]));
      const stale = outOfDateProposals(blocks);
      let decided: ReturnType<typeof decideProposals> = [];
      doc.transact(() => {
        decided = decideProposals(blocks, () => true, outcome);
      });
      expect(stale.size > 0, outcome).toBe(refused);
      expect(decided.length === 0, outcome).toBe(refused && outcome === "accept");
      expect(rowsOf(blocks), outcome).toEqual(rows);
    }
  });
});
