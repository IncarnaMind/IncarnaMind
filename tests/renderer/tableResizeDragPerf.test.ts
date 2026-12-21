/**
 * Live table-resize drag performance and correctness invariants (#1741):
 * - No forced synchronous reflow inside drag frames (`getBoundingClientRect` runs before
 *   mutating `<col>` / `<table>` / `<tr>` styles, and `ResizeGuideOverlay` uses `guide.origin`).
 * - Centered and right-aligned tables keep exact guide coordinates from pre-write geometry.
 * - `TableResize` notifies `onDragging` on start/end so `TableHandles` pauses hover/observer work.
 * - `isLiveTableResizeMutation` ignores mid-drag style mutations inside dragging tables.
 * - `tableNodeColumnWidths` scans rows linearly and handles colspan/rowspan.
 * - `tableHandles.css` uses the fixed viewport drag shield instead of `body *` / `:is(td, th, ...)`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ResizeGuideOverlay } from "../../src/renderer/src/editor/TableResizeGuide";
import { TableResize } from "../../src/renderer/src/editor/tableResize";
import {
  clampRowHeight,
  resizeColumnBorder,
  resizeTableCorner,
} from "../../src/renderer/src/editor/tableResizeCalc";
import {
  isLiveTableResizeMutation,
  measureMaxTableWidth,
  measureMinColWidth,
  measureMinRowHeight,
} from "../../src/renderer/src/editor/tableResizeDom";
import {
  type DragCallbacks,
  startColumnOrCornerDrag,
  startRowDrag,
  type TableResizeGuide,
} from "../../src/renderer/src/editor/tableResizeDrag";
import { tableNodeColumnWidths } from "../../src/renderer/src/editor/tableView";
import { setWritingPlace, WritingPlace } from "../../src/renderer/src/editor/writingPlace";
import { stubEditorDom } from "../helpers/editorDom";

const editors: Editor[] = [];
const roots: Root[] = [];
let nextFrameId = 1;
const queuedFrames = new Map<number, () => void>();

function flushFrames(): void {
  const batch = Array.from(queuedFrames.values());
  queuedFrames.clear();
  for (const run of batch) run();
}

function dispatchWindowEvent(type: string, props: Record<string, unknown> = {}): void {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, props);
  window.dispatchEvent(event);
}

function dispatchTargetEvent(
  target: EventTarget,
  type: string,
  props: Record<string, unknown> = {},
  options: { bubbles?: boolean; cancelable?: boolean } = { bubbles: true, cancelable: true },
): Event {
  const event = new window.Event(type, options);
  Object.assign(event, props);
  target.dispatchEvent(event);
  return event;
}

function makeTable(rows: number, widths?: number[], align?: "center" | "right"): JSONContent {
  return {
    type: "table",
    attrs: align ? { align } : {},
    content: Array.from({ length: rows }, (_, r) => ({
      type: "tableRow",
      content: [0, 1, 2].map((c) => ({
        type: r === 0 ? "tableHeader" : "tableCell",
        attrs: {
          colspan: 1,
          rowspan: 1,
          ...(widths ? { colwidth: [widths[c]] } : {}),
        },
        content: [{ type: "paragraph", content: [{ type: "text", text: `R${r}C${c}` }] }],
      })),
    })),
  };
}

function createEditorInFrame(content: JSONContent[]): {
  editor: Editor;
  frame: HTMLDivElement;
  tableEl: HTMLTableElement;
} {
  const frame = document.createElement("div");
  frame.className = "mind-editor-frame";
  frame.dataset.exportWidth = "600";
  const host = document.createElement("div");
  frame.append(host);
  document.body.append(frame);
  const editor = new Editor({
    element: host,
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  editors.push(editor);
  const tableEl = editor.view.dom.querySelector<HTMLTableElement>("table");
  if (!tableEl) throw new Error("Expected rendered table element");
  return { editor, frame, tableEl };
}

beforeEach(() => {
  stubEditorDom();
  nextFrameId = 1;
  queuedFrames.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", {
    userAgent: "node",
    platform: "Linux",
    languages: ["en"],
    language: "en-US",
    maxTouchPoints: 0,
  });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    const id = nextFrameId++;
    queuedFrames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queuedFrames.delete(id);
  });
  vi.stubGlobal("getComputedStyle", () => ({
    paddingLeft: "8px",
    paddingRight: "8px",
    paddingTop: "4px",
    paddingBottom: "4px",
    borderLeftWidth: "1px",
    borderRightWidth: "1px",
    borderTopWidth: "1px",
    borderBottomWidth: "1px",
    fontSize: "14px",
    lineHeight: "20px",
  }));
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(() => root.unmount());
  }
  for (const editor of editors.splice(0)) {
    if (!editor.isDestroyed) editor.destroy();
  }
  queuedFrames.clear();
  vi.unstubAllGlobals();
});

describe("tableResizeDrag performance and geometry (#1741)", () => {
  // protects=column drag reads table and frame geometry before mutating col widths so drag frames never trigger a forced synchronous reflow (#1741); fails_when=getBoundingClientRect runs after applyTableWidthsToDom inside paint()
  test("column drag measures layout before mutating col widths and passes origin to guide", () => {
    const { editor, frame, tableEl } = createEditorInFrame([makeTable(4, [120, 140, 160])]);
    const events: string[] = [];
    const guides: Array<TableResizeGuide | null> = [];
    const draggingStates: boolean[] = [];

    frame.getBoundingClientRect = () => {
      events.push("frame-rect");
      return { left: 40, top: 20, right: 640, bottom: 520, width: 600, height: 500 } as DOMRect;
    };
    tableEl.getBoundingClientRect = () => {
      events.push("table-rect");
      return { left: 100, top: 80, right: 520, bottom: 280, width: 420, height: 200 } as DOMRect;
    };

    const col0 = tableEl.querySelector<HTMLElement>("colgroup > col");
    if (!col0) throw new Error("Expected col0");
    const origColStyle = col0.style;
    Object.defineProperty(col0, "style", {
      configurable: true,
      value: new Proxy(origColStyle, {
        set(target, prop, value, receiver) {
          if (prop === "width") events.push("write-col-width");
          return Reflect.set(target, prop, value, receiver);
        },
      }),
    });

    let cleanup: (() => void) | null = null;
    const cb: DragCallbacks = {
      setDragging: (active) => draggingStates.push(active),
      setCursor: () => undefined,
      emitGuide: (guide) => guides.push(guide),
      setCleanup: (fn) => {
        cleanup = fn;
      },
    };

    startColumnOrCornerDrag(
      editor,
      "col",
      tableEl,
      0,
      0,
      { clientX: 220, clientY: 100 } as PointerEvent,
      cb,
    );
    expect(draggingStates).toEqual([true]);
    expect(tableEl.dataset.tableDragging).toBe("true");
    // Before pointermove, body[data-table-resizing] must stay unset so body::after never intercepts mousedown/dblclick.
    expect(document.body.dataset.tableResizing).toBeUndefined();

    // Clear startup events and simulate two pointermove events coalescing into one rAF frame.
    queuedFrames.clear();
    events.length = 0;
    dispatchWindowEvent("pointermove", { clientX: 235 });
    expect(document.body.dataset.tableResizing).toBe("col");
    dispatchWindowEvent("pointermove", { clientX: 250 });
    expect(queuedFrames.size).toBe(1);
    flushFrames();

    const lastRectIdx = Math.max(
      events.lastIndexOf("table-rect"),
      events.lastIndexOf("frame-rect"),
    );
    const firstWriteIdx = events.indexOf("write-col-width");
    expect(firstWriteIdx).toBeGreaterThan(-1);
    expect(lastRectIdx).toBeGreaterThan(-1);
    expect(lastRectIdx).toBeLessThan(firstWriteIdx);

    const guide = guides.at(-1);
    expect(guide).toMatchObject({
      kind: "col",
      dragging: true,
      x: 250,
      y: 80,
      length: 200,
      origin: { left: 40, top: 20 },
    });

    // ResizeGuideOverlay renders without reading frame.getBoundingClientRect() when guide.origin is set.
    const container = document.createElement("div");
    frame.append(container);
    const root = createRoot(container);
    roots.push(root);
    events.length = 0;
    act(() => {
      root.render(
        createElement(ResizeGuideOverlay, {
          guide: guide as TableResizeGuide,
          containerRef: { current: container },
        }),
      );
    });
    expect(events).toEqual([]);
    expect(container.querySelector('[data-testid="table-resize-guide"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="table-resize-badge"]')).not.toBeNull();

    dispatchWindowEvent("pointerup");
    expect(draggingStates).toEqual([true, false]);
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(cleanup).toBeNull();
  });

  // protects=centered and right-aligned outer-edge drags compute the guide x coordinate from pre-write table bounds without forcing a reflow (#1741); fails_when=guide x ignores table alignment when total width changes
  test("outer-edge drag computes aligned guide x for center and right tables", () => {
    for (const align of ["center", "right"] as const) {
      const { editor, tableEl } = createEditorInFrame([makeTable(2, [100, 100, 100], align)]);
      tableEl.getBoundingClientRect = () =>
        ({ left: 150, top: 60, right: 450, bottom: 160, width: 300, height: 100 }) as DOMRect;
      const guides: Array<TableResizeGuide | null> = [];
      startColumnOrCornerDrag(
        editor,
        "col",
        tableEl,
        0,
        2,
        { clientX: 450, clientY: 90 } as PointerEvent,
        {
          setDragging: () => undefined,
          setCursor: () => undefined,
          emitGuide: (g) => guides.push(g),
          setCleanup: () => undefined,
        },
      );
      dispatchWindowEvent("pointermove", { clientX: 490 });
      flushFrames();
      // Total grew by +40 (300 -> 340): center shifts left by 20 so right edge is 470; right keeps right at 450.
      const expectedRight = align === "center" ? 470 : 450;
      expect(guides.at(-1)?.x).toBe(expectedRight);
      dispatchWindowEvent("pointercancel");
    }
  });

  // protects=row drag measures table and row bounds before writing tr.style.height so row drag avoids forced synchronous reflow (#1741); fails_when=getBoundingClientRect runs after mutating row style
  test("row drag reads layout before mutating row style height", () => {
    const { editor, frame, tableEl } = createEditorInFrame([makeTable(3, [100, 100, 100])]);
    Object.defineProperty(tableEl, "rows", {
      configurable: true,
      value: tableEl.querySelectorAll("tr"),
    });
    const tr = tableEl.rows[0];
    if (!tr) throw new Error("Expected first row");
    const events: string[] = [];
    const guides: Array<TableResizeGuide | null> = [];

    frame.getBoundingClientRect = () => {
      events.push("frame-rect");
      return { left: 10, top: 10, right: 610, bottom: 510, width: 600, height: 500 } as DOMRect;
    };
    tableEl.getBoundingClientRect = () => {
      events.push("table-rect");
      return { left: 50, top: 40, right: 350, bottom: 160, width: 300, height: 120 } as DOMRect;
    };
    tr.getBoundingClientRect = () => {
      events.push("row-rect");
      return { left: 50, top: 40, right: 350, bottom: 80, width: 300, height: 40 } as DOMRect;
    };
    const origRowStyle = tr.style;
    Object.defineProperty(tr, "style", {
      configurable: true,
      value: new Proxy(origRowStyle, {
        set(target, prop, value, receiver) {
          if (prop === "height") events.push("write-row-height");
          return Reflect.set(target, prop, value, receiver);
        },
      }),
    });

    startRowDrag(editor, tableEl, 0, 0, { clientX: 80, clientY: 80 } as PointerEvent, {
      setDragging: () => undefined,
      setCursor: () => undefined,
      emitGuide: (g) => guides.push(g),
      setCleanup: () => undefined,
    });
    queuedFrames.clear();
    events.length = 0;
    dispatchWindowEvent("pointermove", { clientY: 110 });
    flushFrames();

    const lastRectIdx = Math.max(
      events.lastIndexOf("table-rect"),
      events.lastIndexOf("row-rect"),
      events.lastIndexOf("frame-rect"),
    );
    const firstWriteIdx = events.indexOf("write-row-height");
    expect(firstWriteIdx).toBeGreaterThan(-1);
    expect(lastRectIdx).toBeLessThan(firstWriteIdx);
    expect(guides.at(-1)).toMatchObject({
      kind: "row",
      dragging: true,
      y: 110,
      origin: { left: 10, top: 10 },
    });
    dispatchWindowEvent("pointercancel");
  });

  // protects=isLiveTableResizeMutation suppresses MarginChecks MutationObserver style re-measures only for style writes inside an actively dragged table (#1741); fails_when=mid-drag col/table style writes trigger full MarginChecks re-measurement or non-drag mutations are ignored
  test("isLiveTableResizeMutation filters only style mutations inside dragging tables", () => {
    const { tableEl } = createEditorInFrame([makeTable(2, [100, 100, 100])]);
    const col = tableEl.querySelector("colgroup > col");
    if (!col) throw new Error("Expected col");

    const styleRecord = {
      type: "attributes",
      attributeName: "style",
      target: col,
    } as unknown as MutationRecord;
    const classRecord = {
      type: "attributes",
      attributeName: "class",
      target: tableEl,
    } as unknown as MutationRecord;

    expect(isLiveTableResizeMutation(styleRecord)).toBe(false);
    tableEl.dataset.tableDragging = "true";
    expect(isLiveTableResizeMutation(styleRecord)).toBe(true);
    expect(isLiveTableResizeMutation(classRecord)).toBe(false);
    delete tableEl.dataset.tableDragging;
    expect(isLiveTableResizeMutation(styleRecord)).toBe(false);
  });

  // protects=tableNodeColumnWidths scans rows linearly without nodeAt(pos) and preserves colspan/rowspan width extraction (#1741); fails_when=merged cells or unsized 300-row tables return wrong widths
  test("tableNodeColumnWidths reads 300-row unsized and colspan/rowspan tables accurately", () => {
    const unsized = createEditorInFrame([makeTable(300)]);
    const unsizedNode = unsized.editor.state.doc.nodeAt(0);
    expect(unsizedNode).not.toBeNull();
    expect(unsizedNode && tableNodeColumnWidths(unsizedNode)).toBeNull();

    const merged = createEditorInFrame([
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                attrs: { colspan: 2, rowspan: 1, colwidth: [90, 110] },
                content: [{ type: "paragraph", content: [{ type: "text", text: "Span" }] }],
              },
              {
                type: "tableHeader",
                attrs: { colspan: 1, rowspan: 2, colwidth: [150] },
                content: [{ type: "paragraph", content: [{ type: "text", text: "Tall" }] }],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }],
              },
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [{ type: "paragraph", content: [{ type: "text", text: "B" }] }],
              },
            ],
          },
        ],
      },
    ]);
    const mergedNode = merged.editor.state.doc.nodeAt(0);
    expect(mergedNode && tableNodeColumnWidths(mergedNode)).toEqual([90, 110, 150]);
  });

  // protects=tableHandles.css and styles.css avoid universal/descendant and :has() invalidations across 300-row tables on hover and resize frames (#1741); fails_when=universal resize selectors, .ProseMirror cursor inheritance, .mind-editor-frame/.mind-editor :has() selectors, or table[data-col-widths="true"] :where(th, td) rules return
  test("tableHandles.css and styles.css avoid full-table invalidation selectors during hover and drag", () => {
    const handlesCss = readFileSync(
      resolve(process.cwd(), "src/renderer/src/editor/tableHandles.css"),
      "utf8",
    );
    expect(handlesCss).not.toMatch(/body\[data-table-resizing[^\]]*\]\s*\*/);
    expect(handlesCss).not.toMatch(/data-table-resize-cursor[^\]]*\]\s*:is\(/);
    expect(handlesCss).not.toMatch(/\.ProseMirror\[data-table-resize-cursor/);
    expect(handlesCss).toContain("body[data-table-resizing]::after");
    expect(handlesCss).toContain('body[data-table-resizing="col"]::after');
    expect(handlesCss).toContain('body[data-table-resizing="row"]::after');
    expect(handlesCss).toContain('body[data-table-resizing="corner"]::after');
    expect(handlesCss).toMatch(/\.table-resize-guide--col\s*\{[^}]*cursor:\s*col-resize/s);
    expect(handlesCss).toMatch(/\.table-resize-guide--row\s*\{[^}]*cursor:\s*row-resize/s);

    const stylesCss = readFileSync(resolve(process.cwd(), "src/renderer/src/styles.css"), "utf8");
    expect(stylesCss).not.toMatch(/\.mind-editor(?:-frame)?:has\(/);
    expect(stylesCss).toContain('.mind-editor-frame[data-streamed-draft="true"] .end-hint');
    expect(stylesCss).toContain('.mind-editor[data-writing="true"] .applied-line--band');
    const colWidthsRule = stylesCss.match(/table\[data-col-widths="true"\]\s*\{[^}]*\}/);
    expect(colWidthsRule?.[0]).toBeDefined();
    expect(colWidthsRule?.[0]).not.toContain(":where(th, td)");
  });

  // protects=hovering a column edge routes pointerdown drag and dblclick auto-fit through the hover guide while keeping the guide alive across pointerleave onto itself and sub-threshold clicks (#1741); fails_when=pointerleave onto the guide drops hover, sub-threshold click clears the guide before dblclick, or hover guide drag/auto-fit fails
  test("hover guide handles drag, sub-threshold click + double-click auto-fit, and leave without mutating cells", () => {
    const ctx = createInteractiveTableEditor([40, 140, 160]);
    const { editor, cellAt, guides, docWidths } = ctx;
    const cell0 = cellAt(0, 0);

    // Hovering cell 0's right edge sets data-table-resize-cursor on editor without mutating the cell.
    dispatchTargetEvent(cell0, "pointermove", { clientX: 140, clientY: 100 });
    expect(editor.view.dom.dataset.tableResizeCursor).toBe("col");
    expect(cell0.dataset.tableResizeCursor).toBeUndefined();
    expect(guides.at(-1)).toMatchObject({ kind: "col", dragging: false });

    // Moving from .ProseMirror onto the mounted .table-resize-guide must not clear the hover state.
    const guideEl = document.createElement("div");
    guideEl.className = "table-resize-guide table-resize-guide--col";
    document.body.append(guideEl);
    try {
      dispatchTargetEvent(editor.view.dom, "pointerleave", { relatedTarget: guideEl });
      expect(editor.view.dom.dataset.tableResizeCursor).toBe("col");
      expect(guides.at(-1)).toMatchObject({ kind: "col", dragging: false });

      // A sub-threshold click (< 4 px) on the hover guide keeps the guide mounted for click 2.
      const click1 = new window.Event("pointerdown", { bubbles: true, cancelable: true });
      Object.assign(click1, { button: 0, pointerId: 1, clientX: 140, clientY: 100 });
      editor.storage.tableResize.startHoverDrag?.(click1 as PointerEvent);
      dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 141, clientY: 100 });
      dispatchWindowEvent("pointerup", { pointerId: 1 });
      expect(editor.view.dom.dataset.tableResizeCursor).toBe("col");
      expect(guides.at(-1)).toMatchObject({ kind: "col", dragging: false });

      // Double-click on the hover guide auto-fits the column and clears the hover guide.
      const dbl = new window.Event("dblclick", { bubbles: true, cancelable: true });
      Object.assign(dbl, { clientX: 140, clientY: 100 });
      editor.storage.tableResize.autoFitHover?.(dbl as MouseEvent);
      expect(editor.view.dom.dataset.tableResizeCursor).toBeUndefined();
      expect(guides.at(-1)).toBeNull();

      // Re-hover and drag through startHoverDrag commits the new width.
      const beforeDrag = docWidths();
      const edgeX = 100 + (beforeDrag?.[0] ?? 40);
      dispatchTargetEvent(cellAt(0, 0), "pointermove", { clientX: edgeX, clientY: 100 });
      const dragDown = new window.Event("pointerdown", { bubbles: true, cancelable: true });
      Object.assign(dragDown, { button: 0, pointerId: 2, clientX: edgeX, clientY: 100 });
      editor.storage.tableResize.startHoverDrag?.(dragDown as PointerEvent);
      dispatchWindowEvent("pointermove", { pointerId: 2, clientX: edgeX + 40, clientY: 100 });
      flushFrames();
      dispatchWindowEvent("pointerup", { pointerId: 2 });
      expect(docWidths()?.[0]).toBe((beforeDrag?.[0] ?? 0) + 40);

      // Re-hover and leaveHover clears cursor and guide.
      dispatchTargetEvent(cellAt(0, 0), "pointermove", {
        clientX: 100 + (docWidths()?.[0] ?? 40),
        clientY: 100,
      });
      expect(editor.view.dom.dataset.tableResizeCursor).toBe("col");
      editor.storage.tableResize.leaveHover?.();
      expect(editor.view.dom.dataset.tableResizeCursor).toBeUndefined();
      expect(guides.at(-1)).toBeNull();
    } finally {
      guideEl.remove();
    }
  });

  // protects=WritingPlace toggles data-writing on .mind-editor directly instead of relying on :has(.mind-writing) (#1741); fails_when=data-writing is missing while writing or sticks after clearing
  test("WritingPlace toggles data-writing on .mind-editor when active and clears it on null", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const editor = new Editor({
      element: host,
      extensions: [...noteExtensions(), WritingPlace],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
      },
    });
    editors.push(editor);
    expect(editor.view.dom.getAttribute("data-writing")).toBeNull();
    setWritingPlace(editor, { after: null }, "Writing…");
    expect(editor.view.dom.getAttribute("data-writing")).toBe("true");
    setWritingPlace(editor, null);
    expect(editor.view.dom.getAttribute("data-writing")).toBeNull();
  });

  // protects=bare clicks and jittered double-clicks (< 4 px movement) on column or row borders never mount body[data-table-resizing]::after or commit a stray 1 px resize, so dblclick auto-fit still lands on the table edge (#1741); fails_when=sub-threshold movement mounts the viewport shield or commits a resize
  test("pointerdown and sub-threshold jitter (< 4 px) never mount body[data-table-resizing] or commit a resize", () => {
    const { editor, tableEl } = createEditorInFrame([makeTable(3, [40, 140, 160])]);
    Object.defineProperty(tableEl, "rows", {
      configurable: true,
      value: tableEl.querySelectorAll("tr"),
    });
    const tr = tableEl.rows[0];
    if (!tr) throw new Error("Expected first row");
    tableEl.getBoundingClientRect = () =>
      ({ left: 100, top: 80, right: 440, bottom: 200, width: 340, height: 120 }) as DOMRect;
    tr.getBoundingClientRect = () =>
      ({ left: 100, top: 80, right: 440, bottom: 120, width: 340, height: 40 }) as DOMRect;

    const noopCb: DragCallbacks = {
      setDragging: () => undefined,
      setCursor: () => undefined,
      emitGuide: () => undefined,
      setCleanup: () => undefined,
    };

    // Double-click gestures with 0 px to 3.9 px jitter never mount the shield or alter widths.
    const initialColStyles = Array.from(
      tableEl.querySelectorAll<HTMLElement>(":scope > colgroup > col"),
      (col) => col.style.width,
    );
    for (const jitter of [0, 0.5, 1, -1, 3, -3, 3.9, -3.9]) {
      startColumnOrCornerDrag(
        editor,
        "col",
        tableEl,
        0,
        0,
        { clientX: 140, clientY: 100 } as PointerEvent,
        noopCb,
      );
      expect(document.body.dataset.tableResizing).toBeUndefined();
      dispatchWindowEvent("pointermove", { clientX: 140 + jitter });
      flushFrames();
      expect(document.body.dataset.tableResizing).toBeUndefined();
      dispatchWindowEvent("pointerup");
      expect(document.body.dataset.tableResizing).toBeUndefined();
      const node = editor.state.doc.nodeAt(0);
      expect(node && tableNodeColumnWidths(node)).toEqual([40, 140, 160]);
      expect(
        Array.from(
          tableEl.querySelectorAll<HTMLElement>(":scope > colgroup > col"),
          (col) => col.style.width,
        ),
      ).toEqual(initialColStyles);
    }

    // Row border double-click gestures with < 4 px vertical jitter never mount the shield or alter row height.
    const initialRowHeight = editor.state.doc.nodeAt(0)?.child(0)?.attrs.height ?? null;
    const initialStyleHeight = tr.style.height;
    for (const jitter of [0, 0.5, 1, -1, 3, -3, 3.9, -3.9]) {
      startRowDrag(editor, tableEl, 0, 0, { clientX: 120, clientY: 120 } as PointerEvent, noopCb);
      expect(document.body.dataset.tableResizing).toBeUndefined();
      dispatchWindowEvent("pointermove", { clientY: 120 + jitter });
      flushFrames();
      expect(document.body.dataset.tableResizing).toBeUndefined();
      dispatchWindowEvent("pointerup");
      expect(document.body.dataset.tableResizing).toBeUndefined();
      expect(tr.style.height).toBe(initialStyleHeight);
      expect(editor.state.doc.nodeAt(0)?.child(0)?.attrs.height ?? null).toBe(initialRowHeight);
    }

    // Movement >= 4 px mounts body[data-table-resizing] and clears it on pointerup.
    startColumnOrCornerDrag(
      editor,
      "col",
      tableEl,
      0,
      0,
      { clientX: 140, clientY: 100 } as PointerEvent,
      noopCb,
    );
    dispatchWindowEvent("pointermove", { clientX: 144 });
    expect(document.body.dataset.tableResizing).toBe("col");
    dispatchWindowEvent("pointercancel");
    expect(document.body.dataset.tableResizing).toBeUndefined();

    startRowDrag(editor, tableEl, 0, 0, { clientX: 120, clientY: 120 } as PointerEvent, noopCb);
    dispatchWindowEvent("pointermove", { clientY: 124 });
    expect(document.body.dataset.tableResizing).toBe("row");
    dispatchWindowEvent("pointerup");
    expect(document.body.dataset.tableResizing).toBeUndefined();
  });

  // protects=bare clicks and jittered double-clicks (up to 3.9 px movement) on the corner handle behave like column and row handles, never mounting body[data-table-resizing] or committing a stray resize (#1741); fails_when=sub-threshold movement on the corner handle mounts the drag shield or alters widths
  test("corner handle small movements up to 3.9 px never mount the drag shield or alter widths", () => {
    const startWidths = [40, 140, 160];
    const frame = document.createElement("div");
    frame.className = "mind-editor-frame";
    frame.dataset.exportWidth = "600";
    const host = document.createElement("div");
    frame.append(host);
    document.body.append(frame);
    const editor = new Editor({
      element: host,
      extensions: [...noteExtensions(), TableResize],
      content: { type: "doc", content: [makeTable(3, startWidths)] },
    });
    editors.push(editor);

    const tableEl = editor.view.dom.querySelector<HTMLTableElement>("table");
    if (!tableEl) throw new Error("Expected table");
    tableEl.getBoundingClientRect = () =>
      ({ left: 100, top: 80, right: 440, bottom: 200, width: 340, height: 120 }) as DOMRect;

    const draggingStates: boolean[] = [];
    const guides: Array<TableResizeGuide | null> = [];
    editor.storage.tableResize.onDragging = (active) => draggingStates.push(active);
    editor.storage.tableResize.onGuide = (guide) => guides.push(guide);

    const startCorner = editor.storage.tableResize.startCornerDrag;
    expect(startCorner).not.toBeNull();
    const initialColStyles = Array.from(
      tableEl.querySelectorAll<HTMLElement>(":scope > colgroup > col"),
      (col) => col.style.width,
    );
    const initialTableStyleWidth = tableEl.style.width;

    // Simulate jittered double-click pairs (click 1 and click 2) with up to 3.9 px of movement.
    for (const jitter of [0, 0.5, 1, -1, 3, -3, 3.9, -3.9]) {
      for (let click = 0; click < 2; click++) {
        const downEvent = new window.Event("pointerdown", { bubbles: true, cancelable: true });
        Object.assign(downEvent, { button: 0, pointerId: 1, clientX: 440, clientY: 200 });
        startCorner?.(tableEl, downEvent as PointerEvent);
        expect(document.body.dataset.tableResizing).toBeUndefined();
        dispatchWindowEvent("pointermove", {
          pointerId: 1,
          clientX: 440 + jitter,
          clientY: 200 + jitter,
        });
        flushFrames();
        expect(document.body.dataset.tableResizing).toBeUndefined();
        dispatchWindowEvent("pointerup", { pointerId: 1 });
        expect(document.body.dataset.tableResizing).toBeUndefined();
        expect(tableEl.dataset.tableDragging).toBeUndefined();
        expect(draggingStates.at(-1)).toBe(false);
        const node = editor.state.doc.nodeAt(0);
        expect(node && tableNodeColumnWidths(node)).toEqual(startWidths);
        expect(tableEl.style.width).toBe(initialTableStyleWidth);
        expect(
          Array.from(
            tableEl.querySelectorAll<HTMLElement>(":scope > colgroup > col"),
            (col) => col.style.width,
          ),
        ).toEqual(initialColStyles);
      }
    }

    // Movement >= 4 px mounts body[data-table-resizing]="corner" and clears cleanly on cancel.
    const dragDown = new window.Event("pointerdown", { bubbles: true, cancelable: true });
    Object.assign(dragDown, { button: 0, pointerId: 1, clientX: 440, clientY: 200 });
    startCorner?.(tableEl, dragDown as PointerEvent);
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 444, clientY: 200 });
    expect(document.body.dataset.tableResizing).toBe("corner");
    dispatchWindowEvent("pointercancel", { pointerId: 1 });
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(guides.at(-1)).toBeNull();
  });

  // protects=hand drags (interior border, outer right edge, min-width cap, corner handle, and row edge, including pointerup before rAF) commit the exact same widths and heights as main's pure resize math (#1741); fails_when=frame coalescing or pre-write layout reads alter committed drag sizes
  test("drags commit identical column widths and row heights to the pure resize calculations", () => {
    const startWidths = [120, 140, 160];
    const { editor, tableEl } = createEditorInFrame([makeTable(3, startWidths)]);
    Object.defineProperty(tableEl, "rows", {
      configurable: true,
      value: tableEl.querySelectorAll("tr"),
    });
    const tr = tableEl.rows[0];
    if (!tr) throw new Error("Expected first row");
    tableEl.getBoundingClientRect = () =>
      ({ left: 100, top: 80, right: 520, bottom: 200, width: 420, height: 120 }) as DOMRect;
    tr.getBoundingClientRect = () =>
      ({ left: 100, top: 80, right: 520, bottom: 120, width: 420, height: 40 }) as DOMRect;

    const minColW = measureMinColWidth(tableEl, 1);
    const minCols = [minColW, minColW, minColW];
    const maxW = measureMaxTableWidth(editor, tableEl, 1);
    const minRowH = measureMinRowHeight(tableEl, 1);
    const noopCb: DragCallbacks = {
      setDragging: () => undefined,
      setCursor: () => undefined,
      emitGuide: () => undefined,
      setCleanup: () => undefined,
    };

    const currentWidths = () => {
      const node = editor.state.doc.nodeAt(0);
      return node ? tableNodeColumnWidths(node) : null;
    };

    // 1. Interior border drag (+64 px across 4 pointermoves, coalesced into 1 rAF).
    const expectedInterior = resizeColumnBorder(startWidths, 0, 64, minCols, maxW);
    startColumnOrCornerDrag(
      editor,
      "col",
      tableEl,
      0,
      0,
      { clientX: 220, clientY: 100 } as PointerEvent,
      noopCb,
    );
    for (const dx of [16, 32, 48, 64]) dispatchWindowEvent("pointermove", { clientX: 220 + dx });
    flushFrames();
    dispatchWindowEvent("pointerup");
    expect(currentWidths()).toEqual(expectedInterior);

    // 2. Outer right edge drag (-80 px) with pointerup arriving BEFORE rAF flushes.
    const expectedOuter = resizeColumnBorder(expectedInterior, 2, -80, minCols, maxW);
    startColumnOrCornerDrag(
      editor,
      "col",
      tableEl,
      0,
      2,
      { clientX: 520, clientY: 100 } as PointerEvent,
      noopCb,
    );
    dispatchWindowEvent("pointermove", { clientX: 480 });
    dispatchWindowEvent("pointermove", { clientX: 440 });
    dispatchWindowEvent("pointerup");
    expect(currentWidths()).toEqual(expectedOuter);

    // 3. Minimum column width clamp (-300 px on col 0).
    const expectedMin = resizeColumnBorder(expectedOuter, 0, -300, minCols, maxW);
    startColumnOrCornerDrag(
      editor,
      "col",
      tableEl,
      0,
      0,
      { clientX: 220, clientY: 100 } as PointerEvent,
      noopCb,
    );
    dispatchWindowEvent("pointermove", { clientX: -80 });
    flushFrames();
    dispatchWindowEvent("pointerup");
    expect(currentWidths()).toEqual(expectedMin);

    // 4. Corner drag (-120 px scaling whole table keeping column shares).
    const expectedCorner = resizeTableCorner(expectedMin, -120, minCols, maxW);
    startColumnOrCornerDrag(
      editor,
      "corner",
      tableEl,
      0,
      0,
      { clientX: 440, clientY: 200 } as PointerEvent,
      noopCb,
    );
    dispatchWindowEvent("pointermove", { clientX: 380 });
    dispatchWindowEvent("pointermove", { clientX: 320 });
    dispatchWindowEvent("pointerup");
    expect(currentWidths()).toEqual(expectedCorner);

    // 5. Row drag (+44 px) commits exact clampRowHeight result.
    const expectedRowH = clampRowHeight(40 + 44, minRowH);
    startRowDrag(editor, tableEl, 0, 0, { clientX: 120, clientY: 120 } as PointerEvent, noopCb);
    dispatchWindowEvent("pointermove", { clientY: 142 });
    dispatchWindowEvent("pointermove", { clientY: 164 });
    dispatchWindowEvent("pointerup");
    const rowNode = editor.state.doc.nodeAt(0)?.child(0);
    expect(rowNode?.attrs.height).toBe(expectedRowH);
  });
});

function createInteractiveTableEditor(widths?: number[], options: { collaborate?: boolean } = {}) {
  const frame = document.createElement("div");
  frame.className = "mind-editor-frame";
  frame.dataset.exportWidth = "600";
  const host = document.createElement("div");
  frame.append(host);
  document.body.append(frame);
  const ydoc = options.collaborate ? new Y.Doc() : null;
  const extensions = [
    ...noteExtensions(),
    TableResize,
    ...(ydoc ? [Collaboration.configure({ document: ydoc, field: MIND_CONTENT_FIELD })] : []),
  ];
  const editor = new Editor({
    element: host,
    extensions,
    ...(ydoc ? {} : { content: { type: "doc", content: [makeTable(3, widths)] } }),
  });
  editors.push(editor);
  if (ydoc) {
    editor.commands.setContent({ type: "doc", content: [makeTable(3, widths)] });
    yUndoPluginKey.getState(editor.state)?.undoManager.clear();
  }

  const tableEl = editor.view.dom.querySelector<HTMLTableElement>("table");
  if (!tableEl) throw new Error("Expected rendered table element");

  const defaultColWidths = widths ?? [120, 140, 160];
  frame.getBoundingClientRect = () =>
    ({ left: 40, top: 20, right: 640, bottom: 520, width: 600, height: 500 }) as DOMRect;

  const docWidths = () => {
    const node = editor.state.doc.nodeAt(0);
    return node ? tableNodeColumnWidths(node) : null;
  };
  const docRowHeight = (r: number) => editor.state.doc.nodeAt(0)?.child(r)?.attrs.height ?? null;

  const syncDomGeometry = () => {
    const rows = Array.from(tableEl.querySelectorAll<HTMLTableRowElement>("tr"));
    Object.defineProperty(tableEl, "rows", { configurable: true, value: rows });
    const colWidths = docWidths() ?? defaultColWidths;
    const totalWidth = colWidths.reduce((sum, w) => sum + w, 0);
    let top = 80;
    for (const [r, tr] of rows.entries()) {
      const h = (docRowHeight(r) as number | null) ?? 40;
      const rowTop = top;
      tr.getBoundingClientRect = () =>
        ({
          left: 100,
          top: rowTop,
          right: 100 + totalWidth,
          bottom: rowTop + h,
          width: totalWidth,
          height: h,
        }) as DOMRect;
      let left = 100;
      const cells = Array.from(tr.querySelectorAll<HTMLTableCellElement>("th, td"));
      Object.defineProperty(tr, "cells", { configurable: true, value: cells });
      for (const [c, cell] of cells.entries()) {
        const w = colWidths[c] ?? 100;
        const cellLeft = left;
        cell.getBoundingClientRect = () =>
          ({
            left: cellLeft,
            top: rowTop,
            right: cellLeft + w,
            bottom: rowTop + h,
            width: w,
            height: h,
          }) as DOMRect;
        left += w;
      }
      top += h;
    }
    const totalHeight = top - 80;
    tableEl.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 80,
        right: 100 + totalWidth,
        bottom: 80 + totalHeight,
        width: totalWidth,
        height: totalHeight,
      }) as DOMRect;
    return rows;
  };
  syncDomGeometry();

  const draggingStates: boolean[] = [];
  const guides: Array<TableResizeGuide | null> = [];
  editor.storage.tableResize.onDragging = (active) => draggingStates.push(active);
  editor.storage.tableResize.onGuide = (guide) => guides.push(guide);

  const cellAt = (r: number, c: number) => {
    const rows = syncDomGeometry();
    const cell = rows[r]?.querySelectorAll<HTMLTableCellElement>("th, td")[c];
    if (!cell) throw new Error(`Missing cell (${r}, ${c})`);
    return cell;
  };
  const rowAt = (r: number) => {
    const rows = syncDomGeometry();
    const tr = rows[r];
    if (!tr) throw new Error(`Missing row (${r})`);
    return tr;
  };
  const colStyleWidths = () =>
    Array.from(
      tableEl.querySelectorAll<HTMLElement>(":scope > colgroup > col"),
      (col) => col.style.width,
    );

  return {
    editor,
    tableEl,
    rowAt,
    draggingStates,
    guides,
    cellAt,
    colStyleWidths,
    docWidths,
    docRowHeight,
    syncDomGeometry,
  };
}

describe("tableResize mid-drag interruptions and Undo/Redo (#1741)", () => {
  // protects=losing pointer capture mid-drag ends column, corner, and row drags cleanly, restores pre-drag size, and leaves the next drag working (#1741); fails_when=lostpointercapture leaves tableDragging/body[data-table-resizing] stuck or table widths half-applied
  test("lostpointercapture mid-drag ends the resize cleanly and leaves the next drag working", () => {
    const startWidths = [120, 140, 160];
    const ctx = createInteractiveTableEditor(startWidths);
    const { editor, tableEl, rowAt, draggingStates, guides, cellAt, colStyleWidths, docWidths } =
      ctx;

    // 1. Column drag interrupted by lostpointercapture on tableEl (with real pointer-capture lifecycle).
    const capturedIds = new Set<number>();
    const captureLog: string[] = [];
    Object.defineProperties(tableEl, {
      setPointerCapture: {
        configurable: true,
        value: (id: number) => {
          capturedIds.add(id);
          captureLog.push(`set:${id}`);
        },
      },
      hasPointerCapture: {
        configurable: true,
        value: (id: number) => capturedIds.has(id),
      },
      releasePointerCapture: {
        configurable: true,
        value: (id: number) => {
          capturedIds.delete(id);
          captureLog.push(`release:${id}`);
        },
      },
    });
    const beforeColStyles = colStyleWidths();
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 100,
    });
    // Sub-threshold movement must not capture the pointer (so clicks and double-clicks stay uncaptured).
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 223, clientY: 100 });
    expect(captureLog).toEqual([]);
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 268, clientY: 100 });
    flushFrames();
    expect(captureLog).toEqual(["set:1"]);
    expect(document.body.dataset.tableResizing).toBe("col");
    expect(tableEl.dataset.tableDragging).toBe("true");
    // Unrelated pointer losing capture must not interrupt pointer 1's active drag.
    dispatchTargetEvent(
      tableEl,
      "lostpointercapture",
      { pointerId: 99 },
      { bubbles: true, cancelable: false },
    );
    expect(tableEl.dataset.tableDragging).toBe("true");

    capturedIds.delete(1);
    dispatchTargetEvent(
      tableEl,
      "lostpointercapture",
      { pointerId: 1 },
      { bubbles: true, cancelable: false },
    );
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(draggingStates.at(-1)).toBe(false);
    expect(guides.at(-1)).toBeNull();
    expect(docWidths()).toEqual(startWidths);
    expect(colStyleWidths()).toEqual(beforeColStyles);

    // Must not keep following pointer moves after capture was lost.
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 340, clientY: 100 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(colStyleWidths()).toEqual(beforeColStyles);

    // Next drag captures past 4 px, commits cleanly, and releases capture.
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 2,
      clientX: 220,
      clientY: 100,
    });
    dispatchWindowEvent("pointermove", { pointerId: 2, clientX: 260, clientY: 100 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 2 });
    expect(docWidths()).toEqual([160, 100, 160]);
    expect(captureLog).toEqual(["set:1", "set:2", "release:2"]);

    // 2. Corner drag interrupted by lostpointercapture on window.
    const widthsBeforeCorner = docWidths();
    const stylesBeforeCorner = colStyleWidths();
    const cornerDown = new window.Event("pointerdown", { bubbles: true, cancelable: true });
    Object.assign(cornerDown, { button: 0, pointerId: 3, clientX: 520, clientY: 200 });
    editor.storage.tableResize.startCornerDrag?.(tableEl, cornerDown as PointerEvent);
    dispatchWindowEvent("pointermove", { pointerId: 3, clientX: 440, clientY: 200 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("corner");
    dispatchWindowEvent("lostpointercapture", { pointerId: 3 });
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(docWidths()).toEqual(widthsBeforeCorner);
    expect(colStyleWidths()).toEqual(stylesBeforeCorner);

    // 3. Row drag interrupted by lostpointercapture on tableEl, then next row drag works.
    const beforeRowStyle = rowAt(0).style.height;
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 4,
      clientX: 150,
      clientY: 120,
    });
    dispatchWindowEvent("pointermove", { pointerId: 4, clientX: 150, clientY: 170 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("row");
    dispatchTargetEvent(
      tableEl,
      "lostpointercapture",
      { pointerId: 4 },
      { bubbles: true, cancelable: false },
    );
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(rowAt(0).style.height).toBe(beforeRowStyle);
    expect(ctx.docRowHeight(0)).toBeNull();

    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 5,
      clientX: 150,
      clientY: 120,
    });
    dispatchWindowEvent("pointermove", { pointerId: 5, clientX: 150, clientY: 164 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 5 });
    expect(ctx.docRowHeight(0)).toBe(84);
  });

  // protects=window blur mid-drag ends column, corner, and row drags cleanly, restores pre-drag size, and leaves the next drag working (#1741); fails_when=blur leaves the drag shield mounted or table following later pointer moves
  test("window blur mid-drag ends the resize cleanly and leaves the next drag working", () => {
    const startWidths = [120, 140, 160];
    const ctx = createInteractiveTableEditor(startWidths);
    const { editor, tableEl, rowAt, draggingStates, guides, cellAt, colStyleWidths, docWidths } =
      ctx;

    // 1. Column drag interrupted by window blur.
    const beforeColStyles = colStyleWidths();
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 100,
    });
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 280, clientY: 100 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("col");
    dispatchWindowEvent("blur");

    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(draggingStates.at(-1)).toBe(false);
    expect(guides.at(-1)).toBeNull();
    expect(docWidths()).toEqual(startWidths);
    expect(colStyleWidths()).toEqual(beforeColStyles);

    // Moving the pointer after returning to the window must not keep dragging.
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 350, clientY: 100 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(colStyleWidths()).toEqual(beforeColStyles);

    // Next column drag works.
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 2,
      clientX: 220,
      clientY: 100,
    });
    dispatchWindowEvent("pointermove", { pointerId: 2, clientX: 256, clientY: 100 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 2 });
    expect(docWidths()).toEqual([156, 104, 160]);

    // 2. Corner drag interrupted by window blur.
    const widthsBeforeCorner = docWidths();
    const stylesBeforeCorner = colStyleWidths();
    const cornerDown = new window.Event("pointerdown", { bubbles: true, cancelable: true });
    Object.assign(cornerDown, { button: 0, pointerId: 3, clientX: 520, clientY: 200 });
    editor.storage.tableResize.startCornerDrag?.(tableEl, cornerDown as PointerEvent);
    dispatchWindowEvent("pointermove", { pointerId: 3, clientX: 430, clientY: 200 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("corner");
    dispatchWindowEvent("blur");
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(docWidths()).toEqual(widthsBeforeCorner);
    expect(colStyleWidths()).toEqual(stylesBeforeCorner);

    // 3. Row drag interrupted by window blur, then next row drag works.
    const beforeRowStyle = rowAt(0).style.height;
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 4,
      clientX: 150,
      clientY: 120,
    });
    dispatchWindowEvent("pointermove", { pointerId: 4, clientX: 150, clientY: 180 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("row");
    dispatchWindowEvent("blur");
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(rowAt(0).style.height).toBe(beforeRowStyle);
    expect(ctx.docRowHeight(0)).toBeNull();

    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 5,
      clientX: 150,
      clientY: 120,
    });
    dispatchWindowEvent("pointermove", { pointerId: 5, clientX: 150, clientY: 168 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 5 });
    expect(ctx.docRowHeight(0)).toBe(88);
  });

  // protects=a second pointer pressing down mid-drag ends the active drag cleanly without mixing pointer coordinates or leaving an overlapping drag stuck (#1741); fails_when=pointer 2 jumps widths, starts a corrupted overlapping drag, or leaves the table stuck
  test("a second pointer going down mid-drag ends the resize cleanly and leaves the next drag working", () => {
    const startWidths = [120, 140, 160];
    const ctx = createInteractiveTableEditor(startWidths);
    const { editor, tableEl, rowAt, draggingStates, guides, cellAt, colStyleWidths, docWidths } =
      ctx;

    // 1. Column drag interrupted by a second pointer going down on window.
    const beforeColStyles = colStyleWidths();
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 100,
    });
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 268, clientY: 100 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("col");

    dispatchWindowEvent("pointerdown", { button: 0, pointerId: 2, clientX: 380, clientY: 100 });
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(draggingStates.at(-1)).toBe(false);
    expect(guides.at(-1)).toBeNull();
    expect(docWidths()).toEqual(startWidths);
    expect(colStyleWidths()).toEqual(beforeColStyles);

    // Moves and releases from either pointer must not alter the table.
    dispatchWindowEvent("pointermove", { pointerId: 2, clientX: 410, clientY: 100 });
    dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 300, clientY: 100 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 2 });
    dispatchWindowEvent("pointerup", { pointerId: 1 });
    expect(docWidths()).toEqual(startWidths);
    expect(colStyleWidths()).toEqual(beforeColStyles);

    // 2. Column drag interrupted by a second pointer pressing down directly on another column border.
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 10,
      clientX: 220,
      clientY: 100,
    });
    dispatchWindowEvent("pointermove", { pointerId: 10, clientX: 264, clientY: 100 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("col");
    dispatchTargetEvent(cellAt(0, 1), "pointerdown", {
      button: 0,
      pointerId: 11,
      clientX: 360,
      clientY: 100,
    });
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(draggingStates.at(-1)).toBe(false);
    expect(docWidths()).toEqual(startWidths);
    expect(colStyleWidths()).toEqual(beforeColStyles);
    dispatchWindowEvent("pointermove", { pointerId: 11, clientX: 420, clientY: 100 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 11 });
    expect(docWidths()).toEqual(startWidths);

    // Next fresh drag works cleanly.
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 12,
      clientX: 220,
      clientY: 100,
    });
    dispatchWindowEvent("pointermove", { pointerId: 12, clientX: 260, clientY: 100 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 12 });
    expect(docWidths()).toEqual([160, 100, 160]);

    // 3. Corner drag interrupted by a second pointer.
    const widthsBeforeCorner = docWidths();
    const stylesBeforeCorner = colStyleWidths();
    const cornerDown = new window.Event("pointerdown", { bubbles: true, cancelable: true });
    Object.assign(cornerDown, { button: 0, pointerId: 13, clientX: 520, clientY: 200 });
    editor.storage.tableResize.startCornerDrag?.(tableEl, cornerDown as PointerEvent);
    dispatchWindowEvent("pointermove", { pointerId: 13, clientX: 450, clientY: 200 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("corner");
    dispatchWindowEvent("pointerdown", { button: 0, pointerId: 14, clientX: 200, clientY: 100 });
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(docWidths()).toEqual(widthsBeforeCorner);
    expect(colStyleWidths()).toEqual(stylesBeforeCorner);

    // 4. Row drag interrupted by a second pointer, then next row drag works.
    const beforeRowStyle = rowAt(0).style.height;
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 15,
      clientX: 150,
      clientY: 120,
    });
    dispatchWindowEvent("pointermove", { pointerId: 15, clientX: 150, clientY: 176 });
    flushFrames();
    expect(document.body.dataset.tableResizing).toBe("row");
    dispatchWindowEvent("pointerdown", { button: 0, pointerId: 16, clientX: 200, clientY: 120 });
    expect(tableEl.dataset.tableDragging).toBeUndefined();
    expect(document.body.dataset.tableResizing).toBeUndefined();
    expect(rowAt(0).style.height).toBe(beforeRowStyle);
    expect(ctx.docRowHeight(0)).toBeNull();

    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 17,
      clientX: 150,
      clientY: 120,
    });
    dispatchWindowEvent("pointermove", { pointerId: 17, clientX: 150, clientY: 164 });
    flushFrames();
    dispatchWindowEvent("pointerup", { pointerId: 17 });
    expect(ctx.docRowHeight(0)).toBe(84);
  });

  // protects=multi-frame column, outer-edge, corner, and row drags each commit one Undo step so one Undo returns the pre-drag size and Redo restores it (#1741); fails_when=a drag creates one Undo step per frame, merges into prior typing, or leaves DOM widths/heights out of sync after Undo/Redo
  test("one Undo restores the pre-drag table size in a single step and Redo restores the dragged size", () => {
    const startWidths = [120, 140, 160];
    const ctx = createInteractiveTableEditor(startWidths, { collaborate: true });
    const { editor, tableEl, cellAt, colStyleWidths, docWidths, docRowHeight } = ctx;
    const undoManager = yUndoPluginKey.getState(editor.state)?.undoManager;
    if (!undoManager) throw new Error("Expected Yjs undo manager");

    // 1. Type into cell 0 before dragging so we also verify the drag is its own Undo step.
    editor.commands.setTextSelection(4);
    editor.commands.insertContent("!");
    const textAfterTyping = editor.state.doc.textContent;
    const stepsBeforeCol = undoManager.undoStack.length;
    const stylesBeforeCol = colStyleWidths();

    // Multi-frame interior column drag (+64 px across 5 painted frames).
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 100,
    });
    for (const dx of [12, 24, 36, 48, 64]) {
      dispatchWindowEvent("pointermove", { pointerId: 1, clientX: 220 + dx, clientY: 100 });
      flushFrames();
    }
    dispatchWindowEvent("pointerup", { pointerId: 1 });

    const afterColWidths = docWidths();
    const afterColStyles = colStyleWidths();
    expect(afterColWidths).toEqual([184, 76, 160]);
    expect(undoManager.undoStack.length).toBe(stepsBeforeCol + 1);

    // One Undo restores pre-drag widths in doc and DOM while keeping the earlier typing.
    expect(editor.commands.undo()).toBe(true);
    expect(docWidths()).toEqual(startWidths);
    expect(colStyleWidths()).toEqual(stylesBeforeCol);
    expect(editor.state.doc.textContent).toBe(textAfterTyping);

    // One Redo restores the dragged widths in doc and DOM.
    expect(editor.commands.redo()).toBe(true);
    expect(docWidths()).toEqual(afterColWidths);
    expect(colStyleWidths()).toEqual(afterColStyles);

    // 2. Multi-frame outer right edge drag (-60 px across 4 frames).
    const beforeOuterWidths = docWidths();
    const beforeOuterStyles = colStyleWidths();
    const stepsBeforeOuter = undoManager.undoStack.length;
    dispatchTargetEvent(cellAt(0, 2), "pointerdown", {
      button: 0,
      pointerId: 2,
      clientX: 520,
      clientY: 100,
    });
    for (const dx of [-15, -30, -45, -60]) {
      dispatchWindowEvent("pointermove", { pointerId: 2, clientX: 520 + dx, clientY: 100 });
      flushFrames();
    }
    dispatchWindowEvent("pointerup", { pointerId: 2 });
    const afterOuterWidths = docWidths();
    const afterOuterStyles = colStyleWidths();
    expect(afterOuterWidths).toEqual([184, 76, 100]);
    expect(undoManager.undoStack.length).toBe(stepsBeforeOuter + 1);

    expect(editor.commands.undo()).toBe(true);
    expect(docWidths()).toEqual(beforeOuterWidths);
    expect(colStyleWidths()).toEqual(beforeOuterStyles);
    expect(editor.commands.redo()).toBe(true);
    expect(docWidths()).toEqual(afterOuterWidths);
    expect(colStyleWidths()).toEqual(afterOuterStyles);

    // 3. Multi-frame corner handle drag (+60 px across 4 frames).
    const beforeCornerWidths = docWidths();
    const beforeCornerStyles = colStyleWidths();
    const stepsBeforeCorner = undoManager.undoStack.length;
    const cornerDown = new window.Event("pointerdown", { bubbles: true, cancelable: true });
    Object.assign(cornerDown, { button: 0, pointerId: 3, clientX: 460, clientY: 200 });
    editor.storage.tableResize.startCornerDrag?.(tableEl, cornerDown as PointerEvent);
    for (const dx of [15, 30, 45, 60]) {
      dispatchWindowEvent("pointermove", { pointerId: 3, clientX: 460 + dx, clientY: 200 });
      flushFrames();
    }
    dispatchWindowEvent("pointerup", { pointerId: 3 });
    const afterCornerWidths = docWidths();
    const afterCornerStyles = colStyleWidths();
    expect(afterCornerWidths).not.toEqual(beforeCornerWidths);
    expect(undoManager.undoStack.length).toBe(stepsBeforeCorner + 1);

    expect(editor.commands.undo()).toBe(true);
    expect(docWidths()).toEqual(beforeCornerWidths);
    expect(colStyleWidths()).toEqual(beforeCornerStyles);
    expect(editor.commands.redo()).toBe(true);
    expect(docWidths()).toEqual(afterCornerWidths);
    expect(colStyleWidths()).toEqual(afterCornerStyles);

    // 4. Multi-frame row height drag (+44 px across 4 frames, from auto height null -> 84).
    const stepsBeforeRow = undoManager.undoStack.length;
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 4,
      clientX: 150,
      clientY: 120,
    });
    for (const dy of [11, 22, 33, 44]) {
      dispatchWindowEvent("pointermove", { pointerId: 4, clientX: 150, clientY: 120 + dy });
      flushFrames();
    }
    dispatchWindowEvent("pointerup", { pointerId: 4 });
    expect(docRowHeight(0)).toBe(84);
    expect(undoManager.undoStack.length).toBe(stepsBeforeRow + 1);
    const liveRow = () => editor.view.dom.querySelector<HTMLTableRowElement>("table tr");
    expect(liveRow()?.getAttribute("data-row-height")).toBe("84");
    expect(liveRow()?.style.height).toBe("calc(84 * var(--table-px, 1px))");

    expect(editor.commands.undo()).toBe(true);
    expect(docRowHeight(0)).toBeNull();
    expect(liveRow()?.getAttribute("data-row-height")).toBeNull();
    expect(liveRow()?.style.height).toBe("");

    expect(editor.commands.redo()).toBe(true);
    expect(docRowHeight(0)).toBe(84);
    expect(liveRow()?.getAttribute("data-row-height")).toBe("84");
    expect(liveRow()?.style.height).toBe("calc(84 * var(--table-px, 1px))");

    // Second multi-frame row drag from explicit height (84 -> 120): Undo restores 84, Redo restores 120.
    const stepsBeforeRow2 = undoManager.undoStack.length;
    dispatchTargetEvent(cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 6,
      clientX: 150,
      clientY: 164,
    });
    for (const dy of [9, 18, 27, 36]) {
      dispatchWindowEvent("pointermove", { pointerId: 6, clientX: 150, clientY: 164 + dy });
      flushFrames();
    }
    dispatchWindowEvent("pointerup", { pointerId: 6 });
    expect(docRowHeight(0)).toBe(120);
    expect(undoManager.undoStack.length).toBe(stepsBeforeRow2 + 1);
    expect(liveRow()?.style.height).toBe("calc(120 * var(--table-px, 1px))");

    expect(editor.commands.undo()).toBe(true);
    expect(docRowHeight(0)).toBe(84);
    expect(liveRow()?.style.height).toBe("calc(84 * var(--table-px, 1px))");

    expect(editor.commands.redo()).toBe(true);
    expect(docRowHeight(0)).toBe(120);
    expect(liveRow()?.style.height).toBe("calc(120 * var(--table-px, 1px))");

    // 5. Unsized table drag -> one Undo clears explicit widths back to auto, Redo restores them.
    const unsized = createInteractiveTableEditor(undefined, { collaborate: true });
    const unsizedUndo = yUndoPluginKey.getState(unsized.editor.state)?.undoManager;
    if (!unsizedUndo) throw new Error("Expected Yjs undo manager for unsized table");
    expect(unsized.docWidths()).toBeNull();
    expect(unsized.tableEl.dataset.colWidths).toBeUndefined();

    dispatchTargetEvent(unsized.cellAt(0, 0), "pointerdown", {
      button: 0,
      pointerId: 5,
      clientX: 220,
      clientY: 100,
    });
    for (const dx of [10, 20, 30, 40]) {
      dispatchWindowEvent("pointermove", { pointerId: 5, clientX: 220 + dx, clientY: 100 });
      flushFrames();
    }
    dispatchWindowEvent("pointerup", { pointerId: 5 });
    const draggedUnsized = unsized.docWidths();
    expect(draggedUnsized).toEqual([160, 100, 160]);
    expect(unsized.tableEl.dataset.colWidths).toBe("true");
    expect(unsizedUndo.undoStack.length).toBe(1);

    expect(unsized.editor.commands.undo()).toBe(true);
    expect(unsized.docWidths()).toBeNull();
    expect(unsized.tableEl.dataset.colWidths).toBeUndefined();
    expect(unsized.colStyleWidths()).toEqual(["", "", ""]);

    expect(unsized.editor.commands.redo()).toBe(true);
    expect(unsized.docWidths()).toEqual(draggedUnsized);
    expect(unsized.tableEl.dataset.colWidths).toBe("true");
  });
});
