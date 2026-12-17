/**
 * A writing that adds a row or a column to a table the User already has, rolled back after the
 * User typed in one of its new cells, in a real bound editor (#4392): the User's words stay, in a
 * table whose rows are all as wide as before, with the rest of the new row or column empty beside
 * them; a new row or column the User didn't type in goes whole.
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, GENERATED_MARK, MIND_CONTENT_FIELD } from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { diffStateVectors } from "../../src/shared/proposalRollback";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { boundEditorTo, typeText } from "../helpers/editor";

const FROM_HUB = Symbol("hub");
const REQUEST = "req-staged";

function cell(text: string, header: boolean, marks: Record<string, unknown> = {}): Y.XmlElement {
  const words = new Y.XmlText();
  words.insert(0, text, marks);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [words]);
  const element = new Y.XmlElement(header ? "tableHeader" : "tableCell");
  element.insert(0, [paragraph]);
  return element;
}

function row(texts: readonly string[], header = false): Y.XmlElement {
  const element = new Y.XmlElement("tableRow");
  element.insert(
    0,
    texts.map((text) => cell(text, header)),
  );
  return element;
}

const AI = { [GENERATED_MARK]: {} };

/**
 * The User's table "h1 h2 h3" / "a1 a2 a3" / "b1 b2 b3", and a staged writing `write` makes to it,
 * synced to a window's bound editor.
 */
function tableWith(write: (table: Y.XmlElement) => void) {
  const core = new Y.Doc();
  const blocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  const table = new Y.XmlElement("table");
  table.setAttribute(BLOCK_ID_ATTRIBUTE, "t");
  table.insert(0, [
    row(["h1", "h2", "h3"], true),
    row(["a1", "a2", "a3"]),
    row(["b1", "b2", "b3"]),
  ]);
  core.transact(() => blocks.insert(0, [table]));
  const before = Y.decodeStateVector(Y.encodeStateVector(core));
  core.transact(() => write(table));
  const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), FROM_HUB);
  for (const [from, to] of [
    [core, doc],
    [doc, core],
  ] as const) {
    from.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== FROM_HUB) Y.applyUpdate(to, update, FROM_HUB);
    });
  }
  const editor = boundEditorTo(doc, [ProposalReview]);
  const rollback = () =>
    core.transact(() =>
      resolveProposals(blocks, (ref) => ref.request === REQUEST, "reject", undefined, staged),
    );
  return { core, blocks, editor, rollback };
}

/** The AI adds the row "x1 x2 x3" after "a1 a2 a3". */
const addRow = (table: Y.XmlElement) => {
  const added = new Y.XmlElement("tableRow");
  added.insert(
    0,
    ["x1", "x2", "x3"].map((text) => cell(text, false, AI)),
  );
  setProposal(added, blockProposal({ id: "row", request: REQUEST }, "insert", ""));
  table.insert(2, [added]);
};

/** The AI adds a column before the column `at` (3 is after the last): "c0", "c1", "c2" down it. */
const addColumn = (at: number) => (table: Y.XmlElement) => {
  table.toArray().forEach((each, index) => {
    const added = cell(`c${index}`, index === 0, AI);
    setProposal(added, blockProposal({ id: "column", request: REQUEST }, "insert", ""));
    (each as Y.XmlElement).insert(at, [added]);
  });
};

function typeAfter(editor: Editor, words: string, typed: string): void {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0;
    if (node.textContent === words) found = pos + 1 + words.length;
    return false;
  });
  if (found < 0) throw new Error(`No cell reads "${words}".`);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)));
  typeText(editor, typed);
}

/** The table as the editor shows it: each row's cells' words. */
function shown(editor: Editor): string[][] {
  const rows: string[][] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name !== "tableRow") return true;
    const cells: string[] = [];
    node.forEach((each) => {
      cells.push(each.textContent);
    });
    rows.push(cells);
    return false;
  });
  return rows;
}

/** The table as the Note stores it. */
function stored(blocks: Y.XmlFragment): string[][] {
  const table = blocks.get(0) as Y.XmlElement;
  const words = (element: Y.XmlElement): string =>
    element
      .toArray()
      .map((child) =>
        child instanceof Y.XmlText
          ? child.toString().replace(/<[^>]*>/g, "")
          : child instanceof Y.XmlElement
            ? words(child)
            : "",
      )
      .join("");
  return table
    .toArray()
    .map((each) => (each as Y.XmlElement).toArray().map((part) => words(part as Y.XmlElement)));
}

describe("rolling back a row or column the AI adds to the User's table", () => {
  it.each([
    ["first", "x1", [["U", "", ""]]],
    ["middle", "x2", [["", "U", ""]]],
    ["last", "x3", [["", "", "U"]]],
  ])(
    "keeps a whole new row, empty but for the %s cell the User typed in",
    (_where, words, kept) => {
      const { blocks, editor, rollback } = tableWith(addRow);
      typeAfter(editor, words, "U");
      rollback();
      const expected = [["h1", "h2", "h3"], ["a1", "a2", "a3"], ...kept, ["b1", "b2", "b3"]];
      expect(shown(editor)).toEqual(expected);
      expect(stored(blocks)).toEqual(expected);
      expect(pendingProposals(blocks)).toEqual([]);
    },
  );

  it("takes a new row the User didn't type in whole", () => {
    const { blocks, editor, rollback } = tableWith(addRow);
    typeAfter(editor, "a2", "U");
    rollback();
    const expected = [
      ["h1", "h2", "h3"],
      ["a1", "a2U", "a3"],
      ["b1", "b2", "b3"],
    ];
    expect(shown(editor)).toEqual(expected);
    expect(stored(blocks)).toEqual(expected);
  });

  it.each([
    ["first", 0],
    ["middle", 1],
    ["last", 3],
  ])("keeps a whole new %s column, empty but for the cell the User typed in", (_where, at) => {
    const { blocks, editor, rollback } = tableWith(addColumn(at));
    typeAfter(editor, "c1", "U");
    rollback();
    const expected = [
      ["h1", "h2", "h3"],
      ["a1", "a2", "a3"],
      ["b1", "b2", "b3"],
    ].map((cells, index) => [...cells.slice(0, at), index === 1 ? "U" : "", ...cells.slice(at)]);
    expect(shown(editor)).toEqual(expected);
    expect(stored(blocks)).toEqual(expected);
    expect(pendingProposals(blocks)).toEqual([]);
  });

  it.each([
    [
      "where they cross",
      "xc",
      [
        ["h1", "", "h2", "h3"],
        ["a1", "", "a2", "a3"],
        ["", "U", "", ""],
        ["b1", "", "b2", "b3"],
      ],
    ],
    [
      "in the row alone",
      "x1",
      [
        ["h1", "h2", "h3"],
        ["a1", "a2", "a3"],
        ["U", "", ""],
        ["b1", "b2", "b3"],
      ],
    ],
  ])(
    "keeps the grid of a new row and a new column when the User typed %s",
    (_where, words, expected) => {
      const { blocks, editor, rollback } = tableWith((table) => {
        addColumn(1)(table);
        const added = new Y.XmlElement("tableRow");
        added.insert(
          0,
          ["x1", "xc", "x2", "x3"].map((text) => cell(text, false, AI)),
        );
        setProposal(added, blockProposal({ id: "row", request: REQUEST }, "insert", ""));
        table.insert(2, [added]);
      });
      typeAfter(editor, words, "U");
      rollback();
      expect(shown(editor)).toEqual(expected);
      expect(stored(blocks)).toEqual(expected);
      expect(pendingProposals(blocks)).toEqual([]);
    },
  );

  it("keeps the cell under a new column that stays in a row the User added", () => {
    const { core, blocks, editor, rollback } = tableWith(addColumn(1));
    core.transact(() => (blocks.get(0) as Y.XmlElement).insert(3, [row(["u1", "u2", "u3", "u4"])]));
    typeAfter(editor, "c1", "U");
    rollback();
    const expected = [
      ["h1", "", "h2", "h3"],
      ["a1", "U", "a2", "a3"],
      ["b1", "", "b2", "b3"],
      ["u1", "u2", "u3", "u4"],
    ];
    expect(shown(editor)).toEqual(expected);
    expect(stored(blocks)).toEqual(expected);
  });

  it("takes a new column the User didn't type in whole", () => {
    const { blocks, editor, rollback } = tableWith(addColumn(1));
    typeAfter(editor, "a2", "U");
    rollback();
    const expected = [
      ["h1", "h2", "h3"],
      ["a1", "a2U", "a3"],
      ["b1", "b2", "b3"],
    ];
    expect(shown(editor)).toEqual(expected);
    expect(stored(blocks)).toEqual(expected);
  });
});
