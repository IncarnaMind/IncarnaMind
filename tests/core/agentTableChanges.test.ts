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
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import {
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { hasMarkIn } from "../../src/shared/markKeys";
import {
  decideProposals,
  pendingProposals,
  readProposalAttribute,
} from "../../src/shared/proposals";
import { type Citable, optionsWith, QUOTES } from "../helpers/agentChanges";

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

const KNOWN = new Set(["c1", "c2"]);

/** A Block's or cell's words as they will be, each Citation the Note had as ‹c1› by its id. */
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
          words.push(run.insert);
        }
      } else if (child instanceof Y.XmlElement) {
        const id = child.getAttribute("id");
        if (child.nodeName !== CITATION_NODE) visit(child);
        else words.push(`‹${typeof id === "string" && KNOWN.has(id) ? id : "new"}›`);
      }
    }
  };
  visit(element);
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
) {
  const { doc, blocks } = noteOf(content);
  const read = namedNote(blocks, WORDS);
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

  // protects=prose sent to a table's name replaces the table with it, and a table with another column replaces it with each row's cells kept; fails_when=prose lands beside the table or a column is added as a second table
  it("replaces a table with words sent to its name, and adds a column sent with its rows", () => {
    expect(
      proposed(FIGURES, (named) => [
        { kind: "rewrite", at: named("¶2"), text: "The figures are in the plan." },
      ]).accepted,
    ).toEqual([
      "heading: Key figures",
      "paragraph: The figures are in the plan.",
      "paragraph: The rollout starts in January.",
    ]);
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

  // protects=a table with merged cells keeps its rows and columns: its cells' words change in place, a new row is refused in words; fails_when=a merged table is rebuilt and loses its merged cells
  it("changes a merged table's cells in place, and refuses a new row there", () => {
    const merged: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "t2" },
        content: [
          {
            type: "tableRow",
            content: [{ ...cell("tableHeader", "Pilot"), attrs: { colspan: 2, rowspan: 1 } }],
          },
          row("tableCell", ["Shops"], ["6"]),
        ],
      },
    ];
    const sent =
      (rows: string[][]) =>
      (named: (name: string) => number): NamedChange[] => [
        { kind: "rewrite", at: named("¶1"), text: pipe(...rows) },
      ];
    expect(
      proposed(
        merged,
        sent([
          ["Pilot", ""],
          ["Shops", "14"],
        ]),
      ).waiting,
    ).toEqual(["table", "| Pilot |", "| Shops | ~14 |"]);
    expect(
      proposed(
        merged,
        sent([
          ["Pilot", ""],
          ["Shops", "6"],
          ["Tablets", "40"],
        ]),
      ).refused,
    ).toMatchObject({ key: "agents.propose.tableMerged" });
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
