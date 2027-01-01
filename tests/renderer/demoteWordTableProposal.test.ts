/**
 * Typing or adding a row inside an absorbed Word tracked table/row/cell demotes the `word:`
 * Proposal onto untouched sibling rows or inline runs in the same Undo step, keeping User typing
 * safe on Reject and Clean Copy while leaving pure deletions untouched (#5192).
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { markKeyOf } from "../../src/shared/markKeys";
import { pendingProposals, recordedTarget } from "../../src/shared/proposals";
import { boundEditorTo, typeText } from "../helpers/editor";

const LUIS_INS = { id: "word:w:ins#0", request: "word:w:ins#0" };
const DANA_DEL = { id: "word:w:del#0", request: "word:w:del#0" };
const BOB_DEL = { id: "word:w:del#1", request: "word:w:del#1" };

function p(text: string, marks: Record<string, unknown> = {}): Y.XmlElement {
  const el = new Y.XmlElement("paragraph");
  el.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
  if (text) {
    const t = new Y.XmlText();
    t.insert(0, text, marks);
    el.insert(0, [t]);
  }
  return el;
}

function cell(children: Y.XmlElement[]): Y.XmlElement {
  const el = new Y.XmlElement("tableCell");
  el.setAttribute("colspan", 1 as unknown as string);
  el.setAttribute("rowspan", 1 as unknown as string);
  el.insert(0, children);
  return el;
}

function row(cells: Y.XmlElement[]): Y.XmlElement {
  const el = new Y.XmlElement("tableRow");
  el.insert(0, cells);
  return el;
}

function makeEditor(table: Y.XmlElement) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => blocks.insert(0, [table]));
  const editor = boundEditorTo(doc, [ProposalReview]);
  return { doc, blocks, editor };
}

function replaceText(editor: Editor, needle: string, replacement: string): void {
  let from = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from >= 0 || !node.isTextblock) return from < 0;
    const at = node.textContent.indexOf(needle);
    if (at >= 0) from = pos + 1 + at;
    return false;
  });
  if (from < 0) throw new Error(`"${needle}" not found`);
  const to = from + needle.length;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
  typeText(editor, replacement);
}

function deleteText(editor: Editor, needle: string): void {
  let from = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from >= 0 || !node.isTextblock) return from < 0;
    const at = node.textContent.indexOf(needle);
    if (at >= 0) from = pos + 1 + at;
    return false;
  });
  if (from < 0) throw new Error(`"${needle}" not found`);
  editor.view.dispatch(editor.state.tr.delete(from, from + needle.length));
}

function cellTexts(editor: Editor): string[][] {
  const rows: string[][] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "tableRow") {
      const cells: string[] = [];
      node.forEach((c) => {
        cells.push(c.textContent);
      });
      rows.push(cells);
      return false;
    }
    return true;
  });
  return rows;
}

const undo = (editor: Editor) => yUndoPluginKey.getState(editor.state)?.undoManager.undo();
const stopCapture = (editor: Editor) =>
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();

describe("demoteWordTableProposals", () => {
  it("keeps User-typed words in an added Word row on Reject, clears the card when all cells are replaced, and restores on Undo", () => {
    const para2 = new Y.XmlElement("paragraph");
    para2.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
    const text2 = new Y.XmlText();
    para2.insert(0, [text2]);
    const r2 = row([cell([p("Harbour staff costs")]), cell([para2])]);
    setProposal(r2, blockProposal(LUIS_INS, "insert", ""));
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-1");
    table.insert(0, [row([cell([p("Outlook")]), cell([p("46,013")])]), r2]);
    const { doc, blocks, editor } = makeEditor(table);
    doc.transact(() => {
      text2.insert(0, "65,755 82,734 73,759");
      text2.format(7, 7, {
        [markKeyOf(PROPOSAL_DELETE_MARK, BOB_DEL.id)]: {
          ...BOB_DEL,
          target: recordedTarget("82,734 "),
        },
      });
    });
    yUndoPluginKey.getState(editor.state)?.undoManager.clear();

    // Replace Cell 1: Luis's row proposal demotes onto untouched text in Cell 2, preserving Bob's nested del.
    replaceText(editor, "Harbour staff costs", "13,452");
    stopCapture(editor);
    expect((table.get(1) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect(
      pendingProposals(blocks)
        .map((each) => each.id)
        .sort(),
    ).toEqual([BOB_DEL.id, LUIS_INS.id]);

    // Rejecting Luis keeps the row and the User's typed 13,452, removing only Luis's untouched text.
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    stopCapture(editor);
    expect(cellTexts(editor)).toEqual([
      ["Outlook", "46,013"],
      ["13,452", "82,734 "],
    ]);

    // Undo restores Reject, then replacing Cell 2 clears Luis completely.
    undo(editor);
    stopCapture(editor);
    replaceText(editor, "65,755 82,734 73,759", "42,779");
    stopCapture(editor);
    expect(pendingProposals(blocks)).toEqual([]);
    expect(cellTexts(editor)).toEqual([
      ["Outlook", "46,013"],
      ["13,452", "42,779"],
    ]);

    // Two Undos restore the original row-level Proposal intact.
    undo(editor);
    undo(editor);
    expect((table.get(1) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(LUIS_INS, "insert", ""),
    );
    expect(cellTexts(editor)).toEqual([
      ["Outlook", "46,013"],
      ["Harbour staff costs", "65,755 82,734 73,759"],
    ]);
  });

  it("keeps the row Proposal intact on a pure cut with no typing", () => {
    const r2 = row([cell([p("Cable long 450")]), cell([p("EUR")])]);
    setProposal(r2, blockProposal(DANA_DEL, "delete", "Cable long 450EUR"));
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-cut");
    table.insert(0, [row([cell([p("Item")]), cell([p("Cur")])]), r2]);
    const { editor } = makeEditor(table);

    deleteText(editor, "long ");
    expect((table.get(1) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(DANA_DEL, "delete", "Cable long 450EUR"),
    );
  });

  it("demotes all cells of a tracked Word column together when one cell is typed over", () => {
    const c1 = cell([p("Alpha")]);
    const c2 = cell([p("Beta")]);
    setProposal(c1, blockProposal(LUIS_INS, "insert", ""));
    setProposal(c2, blockProposal(LUIS_INS, "insert", ""));
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-col");
    table.insert(0, [row([cell([p("H1")]), c1]), row([cell([p("R1")]), c2])]);
    const { blocks, editor } = makeEditor(table);

    replaceText(editor, "Alpha", "13,452");
    const r0c1 = (table.get(0) as Y.XmlElement).get(1) as Y.XmlElement;
    const r1c1 = (table.get(1) as Y.XmlElement).get(1) as Y.XmlElement;
    expect(r0c1.getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect(r1c1.getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();

    // Rejecting Luis keeps the column uniform and preserves 13,452.
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    expect(cellTexts(editor)).toEqual([
      ["H1", "13,452"],
      ["R1", ""],
    ]);
    expect(pendingProposals(blocks)).toEqual([]);
  });

  it("pushes a whole-table Word Proposal onto untouched sibling rows when typing in one row or adding a row", () => {
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-whole");
    table.insert(0, [
      row([cell([p("RowA")]), cell([p("100")])]),
      row([cell([p("RowB")]), cell([p("200")])]),
    ]);
    setProposal(table, blockProposal(LUIS_INS, "insert", ""));
    const { blocks, editor } = makeEditor(table);

    replaceText(editor, "RowA", "Mine");
    stopCapture(editor);
    expect(table.getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect((table.get(0) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect((table.get(1) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(LUIS_INS, "insert", ""),
    );

    // Reject removes RowB and 100 while keeping RowA's Mine.
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    stopCapture(editor);
    expect(cellTexts(editor)).toEqual([["Mine", ""]]);
    expect(pendingProposals(blocks)).toEqual([]);

    // Undo twice restores table-level proposal.
    undo(editor);
    undo(editor);
    stopCapture(editor);
    expect(table.getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(blockProposal(LUIS_INS, "insert", ""));

    // Adding a row in the editor pushes the table Proposal onto the two existing rows.
    editor.chain().focus().setTextSelection(4).addRowAfter().run();
    expect(table.getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect((table.get(0) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(LUIS_INS, "insert", ""),
    );
    expect((table.get(1) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect((table.get(2) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(LUIS_INS, "insert", ""),
    );
    expect(PROPOSAL_INSERT_MARK).toBe("proposalInsert");
  });

  it("transfers tracking onto an untouched nested table inside a demoted Word row", () => {
    const nested = new Y.XmlElement("table");
    nested.insert(0, [row([cell([p("450")])])]);
    const r2 = row([cell([nested]), cell([p("EUR")])]);
    setProposal(r2, blockProposal(LUIS_INS, "insert", ""));
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-nested");
    table.insert(0, [row([cell([p("H1")]), cell([p("H2")])]), r2]);
    const { blocks, editor } = makeEditor(table);

    let end = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === "EUR") end = pos + 1 + 3;
    });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)));
    typeText(editor, " 99");
    stopCapture(editor);
    expect(nested.getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(blockProposal(LUIS_INS, "insert", ""));

    // Rejecting Luis removes the nested table's 450 and EUR while keeping " 99".
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    expect(editor.state.doc.textContent).not.toContain("450");
    expect(editor.state.doc.textContent).not.toContain("EUR");
    expect(editor.state.doc.textContent).toContain("99");
    expect(pendingProposals(blocks)).toEqual([]);
  });

  it("keeps whole-table Proposal intact on a row-attribute change such as row-height resize", () => {
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-resize");
    table.insert(0, [
      row([cell([p("RowA")]), cell([p("100")])]),
      row([cell([p("RowB")]), cell([p("200")])]),
    ]);
    setProposal(table, blockProposal(LUIS_INS, "insert", ""));
    const { blocks, editor } = makeEditor(table);

    let rowPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (rowPos < 0 && node.type.name === "tableRow") rowPos = pos;
      return rowPos < 0;
    });
    const rowNode = editor.state.doc.nodeAt(rowPos);
    expect(rowNode).not.toBeNull();
    if (rowNode) {
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(rowPos, undefined, { ...rowNode.attrs, height: 48 }),
      );
    }
    expect(table.getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(blockProposal(LUIS_INS, "insert", ""));
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    expect(editor.state.doc.textContent).toBe("");
    expect(pendingProposals(blocks)).toEqual([]);
  });

  it("demoting a whole-table Word Proposal carries onto an own AI-deleted row but skips a distinct AI-inserted row", () => {
    const aiDel = { id: "ai-del-1", request: "req-del" };
    const aiIns = { id: "ai-ins-1", request: "req-ins" };
    const r0 = row([cell([p("RowA")]), cell([p("100")])]);
    const r1 = row([cell([p("RowB")]), cell([p("200")])]);
    const r2 = row([cell([p("RowC")]), cell([p("300")])]);
    setProposal(r1, blockProposal(aiDel, "delete", "RowB200"));
    setProposal(r2, blockProposal(aiIns, "insert", ""));
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-own-vs-ins");
    table.insert(0, [r0, r1, r2]);
    setProposal(table, blockProposal(LUIS_INS, "insert", ""));
    const { blocks, editor } = makeEditor(table);

    replaceText(editor, "RowA", "Mine");
    expect(table.getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect((table.get(1) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(aiDel, "delete", "RowB200"),
    );
    expect((table.get(2) as Y.XmlElement).getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(aiIns, "insert", ""),
    );

    // Rejecting Luis clears Luis's own words from RowA and RowB (AI-deleted own row), keeping Mine and RowC (AI-inserted row).
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    expect(cellTexts(editor)).toEqual([
      ["Mine", ""],
      ["", ""],
      ["RowC", "300"],
    ]);
    expect(
      pendingProposals(blocks)
        .map((each) => each.id)
        .sort(),
    ).toEqual([aiDel.id, aiIns.id]);
  });

  it("demoting a tracked row skips cells with their own AI Proposal and accepted AI text", () => {
    const aiCol = { id: "ai-col-1", request: "req-col" };
    const aiPendingCell = cell([p("PendingAI")]);
    setProposal(aiPendingCell, blockProposal(aiCol, "insert", ""));
    const aiAcceptedCell = cell([p("AcceptedAI", { [GENERATED_MARK]: {} })]);
    const trackedRow = row([
      cell([p("Harbour")]),
      cell([p("85,356")]),
      aiPendingCell,
      aiAcceptedCell,
    ]);
    setProposal(trackedRow, blockProposal(LUIS_INS, "insert", ""));
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-row-ai-col");
    table.insert(0, [
      row([cell([p("H1")]), cell([p("H2")]), cell([p("H3")]), cell([p("H4")])]),
      trackedRow,
    ]);
    const { blocks, editor } = makeEditor(table);

    replaceText(editor, "85,356", "48,953");
    expect(trackedRow.getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();
    expect(aiPendingCell.getAttribute(PROPOSAL_ATTRIBUTE)).toEqual(
      blockProposal(aiCol, "insert", ""),
    );

    // Rejecting Luis removes only Harbour, leaving 48,953, PendingAI, and AcceptedAI intact.
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    expect(cellTexts(editor)).toEqual([
      ["H1", "H2", "H3", "H4"],
      ["", "48,953", "PendingAI", "AcceptedAI"],
    ]);
    expect(pendingProposals(blocks).map((each) => each.id)).toEqual([aiCol.id]);
  });

  it("addColumnAfter on a table with a tracked row demotes that row so typing in the new cell stays unmarked (seed 18000773)", () => {
    const trackedRow = row([cell([p("Harbour")]), cell([p("85,356")])]);
    setProposal(trackedRow, blockProposal(LUIS_INS, "insert", ""));
    const table = new Y.XmlElement("table");
    table.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-add-col");
    table.insert(0, [row([cell([p("H1")]), cell([p("H2")])]), trackedRow]);
    const { blocks, editor } = makeEditor(table);

    let h2 = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === "H2") h2 = pos + 1;
    });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, h2)));
    expect(editor.commands.addColumnAfter()).toBe(true);
    expect(trackedRow.getAttribute(PROPOSAL_ATTRIBUTE)).toBeUndefined();

    // Type 27,130 into the newly added cell of the tracked row, then edit the existing 85,356 cell.
    let newCellPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "tableRow" && node.textContent.includes("Harbour")) {
        const lastCell = node.lastChild;
        if (lastCell) newCellPos = pos + node.nodeSize - lastCell.nodeSize + 2;
      }
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, newCellPos)),
    );
    typeText(editor, "27,130");
    replaceText(editor, "85,356", "48,953");

    // Rejecting Luis removes only untouched Harbour, keeping User's 48,953 and 27,130.
    resolveInEditor(editor, new Set([LUIS_INS.id]), "reject");
    expect(cellTexts(editor)).toEqual([
      ["H1", "H2", ""],
      ["", "48,953", "27,130"],
    ]);
    expect(pendingProposals(blocks)).toEqual([]);
  });
});
