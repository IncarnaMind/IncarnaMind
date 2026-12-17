/**
 * A Reject that keeps the User's words in a table keeps every row in its columns (#4392): the
 * User merged cells of a table the AI adds, or of their own table with a row it adds, or typed in
 * a column it added before targets were recorded. Real bound editors in two windows.
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, mergeCells, TableMap } from "@tiptap/pm/tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  type ProposalAttribute,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { boundEditorTo, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

const FROM_HUB = Symbol("hub");
const AI = { [GENERATED_MARK]: {} };
const CHANGE = { id: "change-ai", request: "req-ai" };
const ADDED = blockProposal(CHANGE, "insert", "");
const ADDED_BEFORE_TARGETS: ProposalAttribute = { ...CHANGE, kind: "insert" };

function line(text: string, marks: Record<string, unknown> = {}) {
  const block = new Y.XmlElement("paragraph");
  const words = new Y.XmlText();
  words.insert(0, text, marks);
  block.insert(0, [words]);
  return block;
}

function cell(text: string, marks: Record<string, unknown> = {}, change?: ProposalAttribute) {
  const element = new Y.XmlElement("tableCell");
  element.insert(0, [line(text, marks)]);
  if (change) setProposal(element, change);
  return element;
}

function row(cells: Y.XmlElement[], change?: ProposalAttribute) {
  const element = new Y.XmlElement("tableRow");
  element.insert(0, cells);
  if (change) setProposal(element, change);
  return element;
}

function table(rows: Y.XmlElement[], change?: ProposalAttribute) {
  const element = new Y.XmlElement("table");
  element.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
  element.insert(0, rows);
  if (change) setProposal(element, change);
  return element;
}

/** "Mine." and `block` after it, in two windows' bound editors kept in step through the core. */
function note(block: Y.XmlElement) {
  const core = new Y.Doc();
  core.transact(() => core.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [line("Mine."), block]));
  const docs = [new Y.Doc(), new Y.Doc()];
  const all = [core, ...docs];
  for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), FROM_HUB);
  for (const doc of all) {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_HUB) return;
      for (const other of all) if (other !== doc) Y.applyUpdate(other, update, FROM_HUB);
    });
  }
  return docs.map((doc) => boundEditorTo(doc, [ProposalReview], true)) as [Editor, Editor];
}

function tableIn(editor: Editor): { node: ProseMirrorNode; pos: number } {
  let found: { node: ProseMirrorNode; pos: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "table") found = { node, pos };
    return found === null;
  });
  if (!found) throw new Error("The Note has no table.");
  return found;
}

/** The position before the cell whose words are `words`. */
function cellOf(editor: Editor, words: string): number {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.type.name === "tableCell" && node.textContent === words) at = pos;
    return at < 0;
  });
  if (at < 0) throw new Error(`No cell reads "${words}".`);
  return at;
}

function merge(editor: Editor, first: string, last: string): void {
  const { state } = editor;
  const selection = CellSelection.create(state.doc, cellOf(editor, first), cellOf(editor, last));
  mergeCells(state.apply(state.tr.setSelection(selection)), (tr) => editor.view.dispatch(tr));
}

function typeInto(editor: Editor, words: string, typed: string): void {
  const at = cellOf(editor, words);
  const end = at + (editor.state.doc.nodeAt(at)?.nodeSize ?? 2) - 2;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)));
  typeText(editor, typed);
}

/** The table as the User sees it: what each row shows in each column, and whether it is whole. */
function grid(editor: Editor): { rows: string[][]; whole: boolean } {
  const { node } = tableIn(editor);
  const map = TableMap.get(node);
  const rows = Array.from({ length: map.height }, (_, r) =>
    Array.from(
      { length: map.width },
      (_, c) => node.nodeAt(map.map[r * map.width + c] ?? 0)?.textContent ?? "",
    ),
  );
  return { rows, whole: !map.problems };
}

const DECISIONS = { "Reject on the card": new Set([CHANGE.id]), "Reject all": "all" } as const;

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

describe.each(Object.entries(DECISIONS))("%s keeps every row in its columns", (_, decided) => {
  const reject = (editor: Editor) => resolveInEditor(editor, decided, "reject");

  it("when the User merged the first column of the AI's first two rows and typed above and below", () => {
    const added = table(
      [
        row([cell("r1a", AI), cell("r1b", AI)]),
        row([cell("r2a", AI), cell("r2b", AI)]),
        row([cell("r3a", AI), cell("r3b", AI)]),
      ],
      ADDED,
    );
    const [mine, other] = note(added);
    merge(mine, "r1a", "r2a");
    typeInto(mine, "r1b", "Upper note");
    typeInto(other, "r3a", "Lower note");
    reject(mine);
    for (const editor of [mine, other]) {
      expect(grid(editor)).toEqual({
        rows: [
          ["", "Upper note"],
          ["Lower note", ""],
        ],
        whole: true,
      });
    }
  });

  it("when the User merged the first column of the AI's last two rows and typed above and below", () => {
    const added = table(
      [
        row([cell("r1a", AI), cell("r1b", AI)]),
        row([cell("r2a", AI), cell("r2b", AI)]),
        row([cell("r3a", AI), cell("r3b", AI)]),
      ],
      ADDED,
    );
    const [mine, other] = note(added);
    merge(mine, "r2a", "r3a");
    typeInto(mine, "r1b", "Upper note");
    typeInto(other, "r3b", "Lower note");
    reject(mine);
    for (const editor of [mine, other]) {
      expect(grid(editor)).toEqual({
        rows: [
          ["", "Upper note"],
          ["", "Lower note"],
        ],
        whole: true,
      });
    }
  });

  it("when the User merged a cell of their own table into a row the AI added below it", () => {
    const own = table([
      row([cell("u1"), cell("v1")]),
      row([cell("a2", AI), cell("b2", AI)], ADDED),
      row([cell("u3"), cell("v3")]),
    ]);
    const [mine, other] = note(own);
    merge(mine, "u1", "a2");
    reject(other);
    for (const editor of [mine, other]) {
      const { rows, whole } = grid(editor);
      expect(whole).toBe(true);
      expect(rows.map((each) => each.slice(1))).toEqual([["v1"], ["v3"]]);
      expect(rows[1]?.[0]).toBe("u3");
    }
  });

  it("when the User typed in a column the AI added before targets were recorded, blank in its last row", () => {
    const own = table([
      row([cell("u1"), cell("m1", AI, ADDED_BEFORE_TARGETS), cell("v1")]),
      row([cell("u2"), cell("m2", AI, ADDED_BEFORE_TARGETS), cell("v2")]),
      row([cell("u3"), cell("", {}, ADDED_BEFORE_TARGETS), cell("v3")]),
    ]);
    const [mine, other] = note(own);
    typeInto(mine, "m1", "Mine");
    reject(other);
    for (const editor of [mine, other]) {
      expect(grid(editor)).toEqual({
        rows: [
          ["u1", "Mine", "v1"],
          ["u2", "", "v2"],
          ["u3", "", "v3"],
        ],
        whole: true,
      });
    }
  });

  it("when the User merged the headings of two columns the AI added before targets were recorded, one blank, and typed under them", () => {
    const own = table([
      row([
        cell("Item"),
        cell("Year", AI, ADDED_BEFORE_TARGETS),
        cell("Quarter", AI, ADDED_BEFORE_TARGETS),
        cell("Source"),
      ]),
      row([
        cell("Licence"),
        cell("2024", AI, ADDED_BEFORE_TARGETS),
        cell("", {}, ADDED_BEFORE_TARGETS),
        cell("Finance"),
      ]),
      row([
        cell("Payback"),
        cell("2025", AI, ADDED_BEFORE_TARGETS),
        cell("", {}, ADDED_BEFORE_TARGETS),
        cell("Board"),
      ]),
    ]);
    const [mine, other] = note(own);
    merge(mine, "Year", "Quarter");
    typeInto(mine, "2024", "My year");
    reject(other);
    for (const editor of [mine, other]) {
      expect(grid(editor)).toEqual({
        rows: [
          ["Item", "", "", "Source"],
          ["Licence", "My year", "", "Finance"],
          ["Payback", "", "", "Board"],
        ],
        whole: true,
      });
    }
  });
});
