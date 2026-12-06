import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterEach, describe, expect, test } from "vitest";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  commitTableDimensions,
  runAddColumnPreservingWidths,
} from "../../src/renderer/src/editor/tableResizeCommit";
import { tableNodeColumnWidths } from "../../src/renderer/src/editor/tableView";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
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
  getComputedStyle: () => ({
    paddingLeft: "12px",
    paddingRight: "12px",
    paddingTop: "6px",
    paddingBottom: "6px",
    borderLeftWidth: "1px",
    borderRightWidth: "1px",
    borderTopWidth: "1px",
    borderBottomWidth: "1px",
    fontSize: "16px",
    lineHeight: "22px",
  }),
});

const editors: Editor[] = [];

async function createEditor(content: JSONContent[]): Promise<Editor> {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  editors.push(editor);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

describe("tableResizeCommit (#4045)", () => {
  test("inserting a column right of a colspan cell places the new width at the cell's right edge", async () => {
    const editor = await createEditor([
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                attrs: { colspan: 2, rowspan: 1, colwidth: [80, 100] },
                content: [{ type: "paragraph", content: [{ type: "text", text: "Merged" }] }],
              },
              {
                type: "tableHeader",
                attrs: { colspan: 1, rowspan: 1, colwidth: [200] },
                content: [{ type: "paragraph", content: [{ type: "text", text: "Right" }] }],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1, colwidth: [80] },
                content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }],
              },
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1, colwidth: [100] },
                content: [{ type: "paragraph", content: [{ type: "text", text: "B" }] }],
              },
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1, colwidth: [200] },
                content: [{ type: "paragraph", content: [{ type: "text", text: "C" }] }],
              },
            ],
          },
        ],
      },
    ]);

    // Cursor inside the colspan=2 cell "Merged" (spans columns 0 and 1, right edge = 2).
    editor.commands.setTextSelection(4);
    expect(runAddColumnPreservingWidths(editor, "after")).toBe(true);

    const table = editor.state.doc.child(0);
    const widths = tableNodeColumnWidths(table);
    expect(widths).toEqual([80, 100, 150, 200]);
  });

  test("setting only a row height leaves colwidth unset on every cell and clears heightRule", async () => {
    const editor = await createEditor([
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            attrs: { height: 40, heightRule: "exact" },
            content: [
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [{ type: "paragraph", content: [{ type: "text", text: "One" }] }],
              },
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [{ type: "paragraph", content: [{ type: "text", text: "Two" }] }],
              },
            ],
          },
        ],
      },
    ]);

    expect(commitTableDimensions(editor, 0, null, { rowIndex: 0, height: 64 })).toBe(true);
    const table = editor.state.doc.child(0);
    const row = table.child(0);
    expect(row.attrs.height).toBe(64);
    expect(row.attrs.heightRule).toBeNull();
    expect(row.child(0).attrs.colwidth).toBeNull();
    expect(row.child(1).attrs.colwidth).toBeNull();
  });
});
