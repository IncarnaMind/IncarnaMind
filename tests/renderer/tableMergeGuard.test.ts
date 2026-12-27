/**
 * Merge cells is unavailable when the selected cells aren't all of one kind (all the User's, or
 * all of the same waiting suggestion), with the app's waiting-change reason. Splitting stays (#5192).
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { CellSelection } from "@tiptap/pm/tables";
import { DOMParser } from "linkedom";
import { describe, expect, test } from "vitest";
import { PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { mergeCellsReason } from "../../src/renderer/src/editor/tableView";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
const bridge = new Proxy({}, { get: () => () => () => undefined });
Object.assign(page.defaultView, { [BRIDGE_KEY]: bridge, [FILES_BRIDGE_KEY]: bridge });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const cell = (text: string, attrs: Record<string, unknown> = {}, header = false): JSONContent => ({
  type: header ? "tableHeader" : "tableCell",
  attrs: { colspan: 1, rowspan: 1, ...attrs },
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
});

const row = (cells: JSONContent[], proposal?: unknown): JSONContent => ({
  type: "tableRow",
  ...(proposal !== undefined && { attrs: { [PROPOSAL_ATTRIBUTE]: proposal } }),
  content: cells,
});

function createEditor(rows: JSONContent[]): Editor {
  return new Editor({
    element: document.createElement("div"),
    extensions: [...noteExtensions(), ProposalReview],
    content: { type: "doc", content: [{ type: "table", content: rows }] },
  });
}

function cellPos(editor: Editor, rowIndex: number, cellIndex: number): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "table") return true;
    let rPos = pos + 1;
    for (let r = 0; r < node.childCount; r++) {
      const rNode = node.child(r);
      if (r === rowIndex) {
        let cPos = rPos + 1;
        for (let c = 0; c < rNode.childCount; c++) {
          if (c === cellIndex) {
            found = cPos;
            return false;
          }
          cPos += rNode.child(c).nodeSize;
        }
      }
      rPos += rNode.nodeSize;
    }
    return false;
  });
  if (found < 0) throw new Error(`Cell (${rowIndex}, ${cellIndex}) not found`);
  return found;
}

function selectCells(editor: Editor, from: [number, number], to: [number, number]): void {
  const anchor = cellPos(editor, from[0], from[1]);
  const head = cellPos(editor, to[0], to[1]);
  editor.view.dispatch(
    editor.state.tr.setSelection(CellSelection.create(editor.state.doc, anchor, head)),
  );
}

describe("mergeCellsReason and ResizableTable merge guard (#5192)", () => {
  const colA = { id: "col-a", request: "req-a", kind: "insert" as const };
  const colB = { id: "col-b", request: "req-b", kind: "insert" as const };
  const rowA = { id: "row-a", request: "req-row", kind: "insert" as const };

  test("refuses merging a User cell with a suggested column cell (including a User-added row's cell in that column)", () => {
    const editor = createEditor([
      row([
        cell("Quay", {}, true),
        cell("Cost", {}, true),
        cell("Depth", { [PROPOSAL_ATTRIBUTE]: colA }, true),
      ]),
      row([cell("North"), cell("1,200"), cell("9m", { [PROPOSAL_ATTRIBUTE]: colA })]),
      row([cell("East"), cell("15"), cell("")]),
    ]);
    try {
      selectCells(editor, [1, 1], [1, 2]);
      expect(mergeCellsReason(editor.state)).toBe("edit.problem.has-proposals");
      expect(editor.commands.mergeCells()).toBe(false);
      expect(editor.commands.mergeOrSplit()).toBe(false);

      // User-added row (row 2) cell at col 2 has no attribute itself, but lies in suggested column colA.
      selectCells(editor, [2, 1], [2, 2]);
      expect(mergeCellsReason(editor.state)).toBe("edit.problem.has-proposals");
      expect(editor.commands.mergeCells()).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  test("refuses merging across a suggested row or across two different suggestions", () => {
    const editor = createEditor([
      row([
        cell("Quay", {}, true),
        cell("Depth", { [PROPOSAL_ATTRIBUTE]: colA }, true),
        cell("Notes", { [PROPOSAL_ATTRIBUTE]: colB }, true),
      ]),
      row([
        cell("North"),
        cell("9m", { [PROPOSAL_ATTRIBUTE]: colA }),
        cell("ok", { [PROPOSAL_ATTRIBUTE]: colB }),
      ]),
      row([cell("East"), cell("5m"), cell("new")], rowA),
    ]);
    try {
      // Two different suggested columns
      selectCells(editor, [1, 1], [1, 2]);
      expect(mergeCellsReason(editor.state)).toBe("edit.problem.has-proposals");
      expect(editor.commands.mergeCells()).toBe(false);

      // User row and suggested row
      selectCells(editor, [1, 0], [2, 0]);
      expect(mergeCellsReason(editor.state)).toBe("edit.problem.has-proposals");
      expect(editor.commands.mergeCells()).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  test("allows merging same-kind cells (all User's or all same suggestion) and keeps splitCell working", () => {
    const editor = createEditor([
      row([
        cell("Quay", {}, true),
        cell("Cost", {}, true),
        cell("Depth", { [PROPOSAL_ATTRIBUTE]: colA }, true),
      ]),
      row([cell("North"), cell("1,200"), cell("9m", { [PROPOSAL_ATTRIBUTE]: colA })]),
      row([cell("South"), cell("800"), cell("7m", { [PROPOSAL_ATTRIBUTE]: colA })]),
    ]);
    try {
      // Two User cells merge and split back cleanly.
      selectCells(editor, [1, 0], [1, 1]);
      expect(mergeCellsReason(editor.state)).toBeNull();
      expect(editor.commands.mergeCells()).toBe(true);
      expect(editor.state.doc.child(0).child(1).childCount).toBe(2);
      expect(editor.commands.splitCell()).toBe(true);
      expect(editor.state.doc.child(0).child(1).childCount).toBe(3);

      // Two cells of the same suggestion merge and split back via mergeOrSplit too.
      selectCells(editor, [1, 2], [2, 2]);
      expect(mergeCellsReason(editor.state)).toBeNull();
      expect(editor.commands.mergeCells()).toBe(true);
      expect(editor.commands.mergeOrSplit()).toBe(true);
      expect(editor.state.doc.child(0).child(2).childCount).toBe(3);
    } finally {
      editor.destroy();
    }
  });
});
