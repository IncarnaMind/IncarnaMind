import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MIND_CONTENT_FIELD } from "../../src/core";
import { openPackage } from "../../src/core/documents/formats/zip";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { SmartTypography } from "../../src/renderer/src/editor/typography";
import type { LengthUnit } from "../../src/shared/lengthUnits";
import { createTempDataFolder, startCore } from "../helpers/core";
import { wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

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
const view = page.defaultView;
const emptyRect = {
  x: 0,
  y: 0,
  left: 0,
  top: 0,
  right: 400,
  bottom: 200,
  width: 400,
  height: 200,
  toJSON: () => ({}),
};
class FakeDOMRect {
  x: number;
  y: number;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
    this.left = x;
    this.top = y;
    this.right = x + width;
    this.bottom = y + height;
  }
  static fromRect(rect?: { x?: number; y?: number; width?: number; height?: number }) {
    return new FakeDOMRect(rect?.x, rect?.y, rect?.width, rect?.height);
  }
}

class FakeMutationObserver {
  observe() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

Object.assign(view.HTMLElement.prototype, {
  showPopover: () => undefined,
  hidePopover: () => undefined,
});

Object.assign(view, {
  reportError: () => undefined,
  DOMRect: FakeDOMRect,
  MutationObserver: FakeMutationObserver,
  getSelection: () => ({
    rangeCount: 0,
    anchorNode: null,
    focusNode: null,
    removeAllRanges() {},
    addRange() {},
  }),
  getComputedStyle: () => ({
    direction: "ltr",
    getPropertyValue: () => "",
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
    overflow: "visible",
    overflowX: "visible",
    overflowY: "visible",
    display: "block",
    position: "static",
    boxSizing: "border-box",
  }),
});

Object.defineProperty(page, "getSelection", { value: view.getSelection });

for (const [name, value] of Object.entries({
  window: view,
  document: page,
  HTMLElement: view.HTMLElement,
  HTMLInputElement: view.HTMLInputElement,
  Element: view.Element,
  Event: view.Event,
  InputEvent: view.Event,
  KeyboardEvent: view.KeyboardEvent,
  MouseEvent: view.Event,
  Node: view.Node,
  MutationObserver: FakeMutationObserver,
  DOMRect: FakeDOMRect,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  getComputedStyle: view.getComputedStyle,
  navigator: { userAgent: "node" },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}

vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: string) => key,
}));
vi.mock("../../src/renderer/src/editor/Popover", () => ({
  Popover: ({ children }: { children?: unknown }) => children,
}));

const { TableSizePopover } = await import("../../src/renderer/src/editor/TableSizePopover");

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function importedExactRowsDocx(): Buffer {
  // Row 0: exact 600 twips (40 px — rounds to 0.42 in = 40.32 px and 1.06 cm = 40.06 px).
  // Row 1: exact 240 twips (16 px — shorter than the 36 px minRowH floor).
  return wordFile({
    body:
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      '<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr>' +
      '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Col A</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Col B</w:t></w:r></w:p></w:tc>' +
      "</w:tr>" +
      '<w:tr><w:trPr><w:trHeight w:val="240" w:hRule="exact"/></w:trPr>' +
      '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Short 1</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Short 2</w:t></w:r></w:p></w:tc>' +
      "</w:tr></w:tbl>",
  });
}

function setReactInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new view.Event("input", { bubbles: true }));
  input.dispatchEvent(new view.Event("change", { bubbles: true }));
}

async function openImportedEditor(unit: LengthUnit) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { systemRegion: () => (unit === "in" ? "US" : "GB") });
  cleanups.push(() => core.close());

  const { mindId, client } = await importWordBytes(core, dataDir, importedExactRowsDocx(), {
    origin: "own",
  });

  const frame = document.createElement("div");
  frame.setAttribute("data-length-unit", unit);
  frame.setAttribute("data-export-width", "601.73");
  const editorHost = document.createElement("div");
  frame.appendChild(editorHost);
  document.body.appendChild(frame);
  cleanups.push(() => frame.remove());

  const editor = new Editor({
    element: editorHost,
    extensions: [
      ...noteExtensions(),
      SmartTypography,
      Collaboration.configure({ document: client.doc, field: MIND_CONTENT_FIELD }),
    ],
  });
  cleanups.push(() => editor.destroy());
  await new Promise((resolve) => setTimeout(resolve, 20));

  const tableEl = editorHost.querySelector("table");
  if (!tableEl) throw new Error("Expected rendered table");
  Object.defineProperty(tableEl, "getBoundingClientRect", { value: () => emptyRect });
  const domRows = Array.from(tableEl.querySelectorAll("tr"));
  Object.defineProperty(tableEl, "rows", { value: domRows });
  for (const row of domRows) {
    Object.defineProperty(row, "getBoundingClientRect", { value: () => emptyRect });
    const domCells = Array.from(row.querySelectorAll("td, th"));
    Object.defineProperty(row, "cells", { value: domCells });
    for (const cell of domCells) {
      Object.defineProperty(cell, "getBoundingClientRect", {
        value: () => ({ ...emptyRect, width: 200, right: 200 }),
      });
    }
  }
  return { core, mindId, client, editor };
}

function placeSelectionInRow(editor: Editor, rowIndex: number): void {
  let targetPos: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "table") {
      let rowPos = pos + 1;
      for (let i = 0; i < rowIndex; i++) rowPos += node.child(i).nodeSize;
      targetPos = rowPos + 3;
      return false;
    }
    return true;
  });
  if (targetPos === null) throw new Error(`Row ${rowIndex} not found`);
  editor.commands.setTextSelection(targetPos);
}

function tableNodeOf(editor: Editor): ProseMirrorNode {
  let found: ProseMirrorNode | null = null;
  editor.state.doc.descendants((node) => {
    if (node.type.name === "table") {
      found = node;
      return false;
    }
    return true;
  });
  if (!found) throw new Error("Table node missing");
  return found;
}

async function mountAndApplyColumnWidth(editor: Editor, nextColValue: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let closed = false;
  cleanups.push(() => {
    act(() => root.unmount());
    host.remove();
  });

  await act(async () => {
    root.render(
      createElement(TableSizePopover, {
        editor,
        onClose: () => {
          closed = true;
        },
      }),
    );
  });

  const colInput = page.querySelector('[data-testid="table-size-col-width"]') as HTMLInputElement;
  const form = colInput.closest("form");
  expect(colInput).toBeTruthy();
  expect(form).toBeTruthy();

  await act(async () => {
    setReactInputValue(colInput, nextColValue);
  });
  await act(async () => {
    form?.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
  });
  const errorText = page.querySelector('[data-testid="table-size-error"]')?.textContent ?? null;
  return { closed, errorText };
}

async function documentXmlOf(docxBytes: Uint8Array): Promise<string> {
  const pkg = openPackage(docxBytes);
  const xml = await pkg.readText("word/document.xml");
  if (!xml) throw new Error("Missing word/document.xml");
  return xml;
}

describe("TableSizePopover preserves untouched row heights (#4045)", () => {
  test.each([
    { unit: "in" as const, nextCol: "1.5" },
    { unit: "cm" as const, nextCol: "4" },
  ])(
    "changing only column width in $unit keeps an imported exact 40 px row's height and rule in the Note and exported Word file",
    async ({ unit, nextCol }) => {
      const { core, mindId, client, editor } = await openImportedEditor(unit);
      placeSelectionInRow(editor, 0);

      const beforeRow = tableNodeOf(editor).child(0);
      expect(beforeRow.attrs.height).toBe(40);
      expect(beforeRow.attrs.heightRule).toBe("exact");

      const { closed, errorText } = await mountAndApplyColumnWidth(editor, nextCol);
      expect(errorText).toBeNull();
      expect(closed).toBe(true);

      const afterTable = tableNodeOf(editor);
      const afterRow0 = afterTable.child(0);
      expect(afterRow0.attrs.height).toBe(40);
      expect(afterRow0.attrs.heightRule).toBe("exact");
      expect(afterRow0.child(0).attrs.colwidth).not.toEqual([200]);

      await client.settled();
      const exported = await core.exportMind(mindId, { format: "docx" });
      const xml = await documentXmlOf(exported.data);
      expect(xml).toContain('<w:trHeight w:val="600" w:hRule="exact"/>');
      expect(xml).toContain('<w:trHeight w:val="240" w:hRule="exact"/>');
    },
  );

  test("an imported exact row shorter than the floor does not block Apply for a column-width change", async () => {
    const { core, mindId, client, editor } = await openImportedEditor("cm");
    placeSelectionInRow(editor, 1);

    const beforeRow1 = tableNodeOf(editor).child(1);
    expect(beforeRow1.attrs.height).toBe(16);
    expect(beforeRow1.attrs.heightRule).toBe("exact");

    const { closed, errorText } = await mountAndApplyColumnWidth(editor, "4");
    expect(errorText).toBeNull();
    expect(closed).toBe(true);

    const afterRow1 = tableNodeOf(editor).child(1);
    expect(afterRow1.attrs.height).toBe(16);
    expect(afterRow1.attrs.heightRule).toBe("exact");

    await client.settled();
    const exported = await core.exportMind(mindId, { format: "docx" });
    const xml = await documentXmlOf(exported.data);
    expect(xml).toContain('<w:trHeight w:val="240" w:hRule="exact"/>');
  });
});
