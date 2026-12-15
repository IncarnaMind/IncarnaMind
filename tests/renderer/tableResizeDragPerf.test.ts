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
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ResizeGuideOverlay } from "../../src/renderer/src/editor/TableResizeGuide";
import { isLiveTableResizeMutation } from "../../src/renderer/src/editor/tableResizeDom";
import {
  type DragCallbacks,
  startColumnOrCornerDrag,
  startRowDrag,
  type TableResizeGuide,
} from "../../src/renderer/src/editor/tableResizeDrag";
import { tableNodeColumnWidths } from "../../src/renderer/src/editor/tableView";
import { stubEditorDom } from "../helpers/editorDom";

const editors: Editor[] = [];
const roots: Root[] = [];
let queuedFrames: Array<() => void> = [];

function flushFrames(): void {
  const batch = queuedFrames.splice(0);
  for (const run of batch) run();
}

function dispatchWindowEvent(type: string, props: Record<string, unknown> = {}): void {
  const event = new window.Event(type);
  Object.assign(event, props);
  window.dispatchEvent(event);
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
  queuedFrames = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", {
    userAgent: "node",
    platform: "Linux",
    languages: ["en"],
    language: "en-US",
    maxTouchPoints: 0,
  });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    queuedFrames.push(cb);
    return queuedFrames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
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
  queuedFrames = [];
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
    expect(document.body.dataset.tableResizing).toBe("col");

    // Clear startup events and simulate two pointermove events coalescing into one rAF frame.
    queuedFrames.length = 0;
    events.length = 0;
    dispatchWindowEvent("pointermove", { clientX: 235 });
    dispatchWindowEvent("pointermove", { clientX: 250 });
    expect(queuedFrames).toHaveLength(1);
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
    queuedFrames.length = 0;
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

  // protects=tableHandles.css avoids universal body * and descendant :is(td, th, td *, th *) invalidation during hover and resize drags (#1741); fails_when=universal resize selectors return and stall 300-row tables on pointerdown
  test("tableHandles.css uses a fixed ::after shield instead of universal descendant selectors", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/renderer/src/editor/tableHandles.css"),
      "utf8",
    );
    expect(css).not.toMatch(/body\[data-table-resizing[^\]]*\]\s*\*/);
    expect(css).not.toMatch(/data-table-resize-cursor[^\]]*\]\s*:is\(/);
    expect(css).toContain("body[data-table-resizing]::after");
    expect(css).toContain('body[data-table-resizing="col"]::after');
    expect(css).toContain('body[data-table-resizing="row"]::after');
    expect(css).toContain('body[data-table-resizing="corner"]::after');
  });
});
