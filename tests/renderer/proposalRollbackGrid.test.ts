/**
 * A writing that adds rows or columns to a table the User already has, decided after the User
 * typed in one of its new cells, in two real bound editors (#4392). Its rollback keeps the User's
 * words: when they typed in any cell the writing added to a table, every column it added there
 * stays, empty but for their words, and new rows they typed in stay whole; otherwise all it added
 * goes. No row that stays loses a cell, so the table keeps its shape however its cells are merged.
 * Reject and Reject all take all it added out, as on main.
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, mergeCells, TableMap } from "@tiptap/pm/tables";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, GENERATED_MARK, MIND_CONTENT_FIELD } from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import {
  ProposalReview,
  pendingIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import { diffStateVectors } from "../../src/shared/proposalRollback";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { boundEditorTo, typeText } from "../helpers/editor";

const FROM_HUB = Symbol("hub");
const REQUEST = "req-staged";
const EARLIER = "req-earlier";
const AI = { [GENERATED_MARK]: {} };

type Decision = "rollback" | "Reject item" | "Reject all";
const DECISIONS: Decision[] = ["rollback", "Reject item", "Reject all"];

function cell(text: string, header: boolean, marks: Record<string, unknown> = {}): Y.XmlElement {
  const words = new Y.XmlText();
  words.insert(0, text, marks);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [words]);
  const element = new Y.XmlElement(header ? "tableHeader" : "tableCell");
  element.insert(0, [paragraph]);
  return element;
}

function row(texts: readonly string[], header = false, marks: Record<string, unknown> = {}) {
  const element = new Y.XmlElement("tableRow");
  element.insert(
    0,
    texts.map((text) => cell(text, header, marks)),
  );
  return element;
}

/** A table of the User's: "h1 h2 h3" over "a1 a2 a3" and "b1 b2 b3", with `tag` before each word. */
function usersTable(id: string, tag = ""): Y.XmlElement {
  const table = new Y.XmlElement("table");
  table.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  table.insert(0, [
    row([`${tag}h1`, `${tag}h2`, `${tag}h3`], true),
    row([`${tag}a1`, `${tag}a2`, `${tag}a3`]),
    row([`${tag}b1`, `${tag}b2`, `${tag}b3`]),
  ]);
  return table;
}

const tableAt = (blocks: Y.XmlFragment, index = 0) => blocks.get(index) as Y.XmlElement;

/** A writing adds the row `texts` at `at`, its words the AI's. */
const addRow =
  (at: number, texts: readonly string[], request = REQUEST, id = `row-${at}`) =>
  (table: Y.XmlElement) => {
    const added = row(texts, false, AI);
    setProposal(added, blockProposal({ id, request }, "insert", ""));
    table.insert(at, [added]);
  };

/** A writing adds a column before the cell `at` of each row, `${name}0`, `${name}1`, … down it. */
const addColumn =
  (at: number, name = "c", request = REQUEST, id = `column-${name}`) =>
  (table: Y.XmlElement) => {
    table.toArray().forEach((each, index) => {
      const added = cell(`${name}${index}`, index === 0, AI);
      setProposal(added, blockProposal({ id, request }, "insert", ""));
      (each as Y.XmlElement).insert(at, [added]);
    });
  };

/**
 * The Note's Blocks, with `earlier` written (still waiting) before the staged writing `write`;
 * two windows and the core sync with each other at once, as the app's do.
 */
function noteWith(
  blocks: () => Y.XmlElement[],
  write: (blocks: Y.XmlFragment) => void,
  earlier: (blocks: Y.XmlFragment) => void = () => {},
) {
  const core = new Y.Doc();
  const fragment = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() => fragment.insert(0, blocks()));
  core.transact(() => earlier(fragment));
  const before = Y.decodeStateVector(Y.encodeStateVector(core));
  core.transact(() => write(fragment));
  const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
  const docs = [new Y.Doc(), new Y.Doc()];
  for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), FROM_HUB);
  const all = [core, ...docs];
  for (const doc of all) {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_HUB) return;
      for (const other of all) if (other !== doc) Y.applyUpdate(other, update, FROM_HUB);
    });
  }
  const [mine, other] = docs.map((doc) => boundEditorTo(doc, [ProposalReview])) as [Editor, Editor];
  const decide = (decision: Decision | "Accept") => {
    if (decision === "rollback") {
      core.transact(() =>
        resolveProposals(fragment, (ref) => ref.request === REQUEST, "reject", undefined, staged),
      );
      return;
    }
    const ids = new Set(
      pendingIn(other.state)
        .filter((each) => each.request === REQUEST)
        .map((each) => each.id),
    );
    if (decision === "Reject all") resolveInEditor(other, "all", "reject");
    else resolveInEditor(other, ids, decision === "Accept" ? "accept" : "reject");
  };
  return { blocks: fragment, mine, other, decide };
}

const oneTable = (write: (table: Y.XmlElement) => void) =>
  noteWith(
    () => [usersTable("t")],
    (blocks) => write(tableAt(blocks)),
  );

function cellPos(editor: Editor, words: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    const role = node.type.spec.tableRole;
    if (role === "cell" || role === "header_cell") {
      if (node.textContent === words) found = pos;
      return false;
    }
    return true;
  });
  if (found < 0) throw new Error(`No cell reads "${words}".`);
  return found;
}

function typeIn(editor: Editor, words: string, typed: string): void {
  const at = cellPos(editor, words) + 2 + words.length;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
  typeText(editor, typed);
}

/** Merges the cells from `first` to `last` as the User does from the table's menu. */
function merge(editor: Editor, first: string, last: string): void {
  const selection = CellSelection.create(
    editor.state.doc,
    cellPos(editor, first),
    cellPos(editor, last),
  );
  editor.view.dispatch(editor.state.tr.setSelection(selection));
  if (!mergeCells(editor.state, (tr) => editor.view.dispatch(tr))) throw new Error("No merge.");
}

const spans = (colspan: unknown, rowspan: unknown) =>
  `${Number(colspan) > 1 ? `|${colspan}` : ""}${Number(rowspan) > 1 ? `^${rowspan}` : ""}`;

/** Each table as a window shows it: each row's cells' words, a merged cell's span after them. */
function shown(editor: Editor): string[][][] {
  const tables: string[][][] = [];
  editor.state.doc.forEach((block) => {
    if (block.type.name !== "table") return;
    expect(TableMap.get(block).problems ?? null).toBeNull();
    const rows: string[][] = [];
    block.forEach((each: ProseMirrorNode) => {
      const cells: string[] = [];
      each.forEach((one) => {
        cells.push(one.textContent + spans(one.attrs.colspan, one.attrs.rowspan));
      });
      rows.push(cells);
    });
    tables.push(rows);
  });
  return tables;
}

/** Each table as the Note stores it. */
function stored(blocks: Y.XmlFragment): string[][][] {
  const words = (element: Y.XmlElement): string =>
    element
      .toArray()
      .map((child) => {
        if (child instanceof Y.XmlText) return child.toString().replace(/<[^>]*>/g, "");
        return child instanceof Y.XmlElement ? words(child) : "";
      })
      .join("");
  return blocks
    .toArray()
    .filter((block): block is Y.XmlElement => block instanceof Y.XmlElement)
    .filter((block) => block.nodeName === "table")
    .map((table) =>
      table.toArray().map((each) =>
        (each as Y.XmlElement).toArray().map((part) => {
          const one = part as Y.XmlElement;
          return words(one) + spans(one.getAttribute("colspan"), one.getAttribute("rowspan"));
        }),
      ),
    );
}

function expectNote(n: ReturnType<typeof noteWith>, expected: string[][][]): void {
  expect(shown(n.mine)).toEqual(expected);
  expect(shown(n.other)).toEqual(expected);
  expect(stored(n.blocks)).toEqual(expected);
  expect(pendingProposals(n.blocks).filter((each) => each.request === REQUEST)).toEqual([]);
}

const ORIGINAL = [
  ["h1", "h2", "h3"],
  ["a1", "a2", "a3"],
  ["b1", "b2", "b3"],
];

/** `rows` with an empty column before the cell `at`, but where `filled` gives words. */
const withColumn = (rows: string[][], at: number, filled: Record<number, string> = {}) =>
  rows.map((cells, index) => [...cells.slice(0, at), filled[index] ?? "", ...cells.slice(at)]);

describe.each(DECISIONS)("%s of rows and columns the AI adds to the User's table", (decision) => {
  const kept = (rollback: string[][]) => [decision === "rollback" ? rollback : ORIGINAL];

  it.each([
    ["first", "x1", ["U", "", ""]],
    ["middle", "x2", ["", "U", ""]],
    ["last", "x3", ["", "", "U"]],
  ])("keeps a new row whole, empty but for its %s cell the User typed in", (_where, words, row) => {
    const n = oneTable(addRow(2, ["x1", "x2", "x3"]));
    typeIn(n.mine, words, "U");
    n.decide(decision);
    expectNote(n, kept([ORIGINAL[0], ORIGINAL[1], row, ORIGINAL[2]] as string[][]));
  });

  it.each([
    ["first", 0],
    ["middle", 1],
    ["last", 3],
  ])("keeps a new %s column whole, empty but for the cell the User typed in", (_where, at) => {
    const n = oneTable(addColumn(at));
    typeIn(n.mine, "c1", "U");
    n.decide(decision);
    expectNote(n, kept(withColumn(ORIGINAL, at, { 1: "U" })));
  });

  it("keeps a new column the User typed in in its heading", () => {
    const n = oneTable(addColumn(1));
    typeIn(n.mine, "c0", "U");
    n.decide(decision);
    expectNote(n, kept(withColumn(ORIGINAL, 1, { 0: "U" })));
  });

  it("takes a new row and a new column the User didn't type in out whole", () => {
    const n = oneTable((table) => {
      addColumn(1)(table);
      addRow(2, ["x1", "xc", "x2", "x3"])(table);
    });
    typeIn(n.mine, "a2", "U");
    n.decide(decision);
    expectNote(n, [[ORIGINAL[0], ["a1", "a2U", "a3"], ORIGINAL[2]] as string[][]]);
  });

  it.each([
    ["where they cross", "xc", ["", "U", "", ""]],
    ["in the row alone", "x1", ["U", "", "", ""]],
  ])("keeps every new column when the User typed in a new row %s", (_where, words, typedRow) => {
    const n = oneTable((table) => {
      addColumn(1)(table);
      addRow(2, ["x1", "xc", "x2", "x3"])(table);
    });
    typeIn(n.mine, words, "U");
    n.decide(decision);
    const columns = withColumn(ORIGINAL, 1);
    expectNote(n, kept([columns[0], columns[1], typedRow, columns[2]] as string[][]));
  });

  it("keeps two separate new columns of one change, and its row, when the User typed in one and the row", () => {
    const n = oneTable((table) => {
      addColumn(3, "d", REQUEST, "columns")(table);
      addColumn(1, "c", REQUEST, "columns")(table);
      addRow(2, ["x1", "xc", "x2", "x3", "xd"])(table);
    });
    typeIn(n.mine, "d1", "U");
    typeIn(n.other, "x2", "V");
    n.decide(decision);
    const columns = withColumn(withColumn(ORIGINAL, 3, { 1: "U" }), 1);
    expectNote(n, kept([columns[0], columns[1], ["", "", "V", "", ""], columns[2]] as string[][]));
  });

  it.each([
    [
      "two cells of a row",
      "a2",
      "a3",
      [
        ["h1", "", "h2", "h3"],
        ["a1", "U", "a2a3|2"],
        ["b1", "", "b2", "b3"],
      ],
      [
        ["h1", "h2", "h3"],
        ["a1", "a2a3|2"],
        ["b1", "b2", "b3"],
      ],
    ],
    [
      "two cells of a column",
      "a2",
      "b2",
      [
        ["h1", "", "h2", "h3"],
        ["a1", "U", "a2b2^2", "a3"],
        ["b1", "", "b3"],
      ],
      [
        ["h1", "h2", "h3"],
        ["a1", "a2b2^2", "a3"],
        ["b1", "b3"],
      ],
    ],
  ])(
    "keeps the shape when the User merged %s and typed in the new column",
    (_what, from, to, rollback, others) => {
      const n = oneTable(addColumn(1));
      merge(n.mine, from, to);
      typeIn(n.mine, "c1", "U");
      n.decide(decision);
      expectNote(n, [decision === "rollback" ? rollback : others] as string[][][]);
    },
  );
});

describe("the rollback of one writing among others", () => {
  it.each([
    [
      "the rolled-back writing's column",
      "c1",
      [
        ["h1", "e0", "h2", "h3", ""],
        ["a1", "e1", "a2", "a3", "U"],
        ["b1", "e2", "b2", "b3", ""],
      ],
    ],
    [
      "the other writing's column",
      "e1",
      [
        ["h1", "e0", "h2", "h3"],
        ["a1", "e1U", "a2", "a3"],
        ["b1", "e2", "b2", "b3"],
      ],
    ],
  ])(
    "leaves another writing's column as it is when the User typed in %s",
    (_where, words, expected) => {
      const n = noteWith(
        () => [usersTable("t")],
        (blocks) => addColumn(4)(tableAt(blocks)),
        (blocks) => addColumn(1, "e", EARLIER)(tableAt(blocks)),
      );
      typeIn(n.mine, words, "U");
      n.decide("rollback");
      expectNote(n, [expected]);
      expect(pendingProposals(n.blocks).map((each) => each.request)).toEqual([EARLIER]);
    },
  );

  it("puts a table the User didn't type in back as it was, when they typed in another the change also added to", () => {
    const n = noteWith(
      () => [usersTable("t"), usersTable("s", "s")],
      (blocks) => {
        addColumn(1)(tableAt(blocks, 0));
        addColumn(1, "k")(tableAt(blocks, 1));
        addRow(1, ["sx1", "sxk", "sx2", "sx3"])(tableAt(blocks, 1));
      },
    );
    typeIn(n.mine, "c1", "U");
    n.decide("rollback");
    expectNote(n, [
      withColumn(ORIGINAL, 1, { 1: "U" }),
      ORIGINAL.map((cells) => cells.map((text) => `s${text}`)),
    ]);
  });

  it("keeps the cell under a new column that stays in a row the User added", () => {
    const n = noteWith(
      () => [usersTable("t")],
      (blocks) => addColumn(1)(tableAt(blocks)),
    );
    tableAt(n.blocks).insert(3, [row(["u1", "u2", "u3", "u4"])]);
    typeIn(n.mine, "c1", "U");
    n.decide("rollback");
    expectNote(n, [[...withColumn(ORIGINAL, 1, { 1: "U" }), ["u1", "u2", "u3", "u4"]]]);
  });

  it("leaves Accept as it was: the AI's words stay with the User's", () => {
    const n = oneTable(addColumn(1));
    typeIn(n.mine, "c1", "U");
    n.decide("Accept");
    expectNote(n, [withColumn(ORIGINAL, 1, { 0: "c0", 1: "c1U", 2: "c2" })]);
  });
});

describe.each(DECISIONS)("%s of a new row a merged cell reaches into", (decision) => {
  // protects=a new row without the User's words goes, as on main, though a cell of a row that stays was merged down into it; main leaves that cell spanning two rows, which the windows then pad, and so does this; fails_when=the rollback keeps the row or loses the column the User typed in
  it("takes the row out as main does and keeps the column the User typed in", () => {
    const n = oneTable((table) => {
      addColumn(1)(table);
      addRow(2, ["x1", "xc", "x2", "x3"])(table);
    });
    merge(n.mine, "a3", "x3");
    typeIn(n.mine, "c1", "U");
    n.decide(decision);
    expect(stored(n.blocks)).toEqual([
      decision === "rollback"
        ? [
            ["h1", "", "h2", "h3"],
            ["a1", "U", "a2", "a3x3^2"],
            ["b1", "", "b2", "b3"],
          ]
        : [
            ["h1", "h2", "h3"],
            ["a1", "a2", "a3x3^2"],
            ["b1", "b2", "b3"],
          ],
    ]);
    expect(shown(n.other)).toEqual(shown(n.mine));
  });
});
