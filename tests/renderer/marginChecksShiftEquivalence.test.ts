/**
 * Proves that MarginChecks' vertical-shift shortcuts always agree mark-for-mark with a fresh full
 * measure (#1741):
 * - Two-column tables and comparison tables fall back to a full measure so growth or block paste
 *   in cell A never moves cell B's marks.
 * - Touched blocks are kept across a structural change in the same frame so an in-place edit plus
 *   a block insert/delete in one frame re-measures the edited block instead of skipping it.
 * - Random differential comparison over Notes with tables, nested lists, pictures, folds, code
 *   blocks and Chinese, with one and two changes per frame, matches a fresh full measure on every
 *   mark.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  ANSWER_BLOCK,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  QUESTION_BLOCK,
} from "../../src/core/api";
import { ClaimChecks } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { QuestionFold, toggleFold } from "../../src/renderer/src/editor/questionFold";

const MIND_ID = "mind-shift-equiv";
const LINE_HEIGHT = 24;
const ROW_STEP = 32;
const EDITOR_WIDTH = 680;

const makeCheck = (id: string, index: number, text: string): ClaimCheckAttributes => ({
  id,
  request: "req-1",
  action: "check-against-documents",
  state: index % 3 === 0 ? "contradicted" : "supported",
  text,
  evidence: null,
  says: null,
  unsupported: null,
  calculation: null,
  reason: null,
  detail: null,
  providerId: null,
  modelId: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-11-14T00:00:00.000Z",
});

function makeDomRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    width,
    height,
    toJSON: () => ({}),
  };
}

let root: Root | null = null;
let container: HTMLElement;
let editor: Editor | null = null;
let resizeCallbacks: { target: Element; callback: ResizeObserverCallback }[] = [];
let rafQueue: { id: number; cb: FrameRequestCallback }[] = [];
let nextRafId = 1;

function flushRafs(): void {
  const batch = rafQueue;
  rafQueue = [];
  for (const entry of batch) entry.cb(performance.now());
}

function triggerResize(target: Element): void {
  for (const entry of resizeCallbacks) {
    if (entry.target === target) entry.callback([], {} as ResizeObserver);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  resizeCallbacks = [];
  rafQueue = [];
  nextRafId = 1;

  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(document, "styleSheets", { value: [] });
  Object.defineProperty(document, "fonts", {
    value: {
      status: "loaded",
      addEventListener: () => {},
      removeEventListener: () => {},
      ready: Promise.resolve(),
    },
  });
  Object.defineProperty(document, "getSelection", {
    configurable: true,
    value: () => ({
      rangeCount: 0,
      anchorNode: null,
      focusNode: null,
      anchorOffset: 0,
      focusOffset: 0,
      isCollapsed: true,
      removeAllRanges: () => {},
      addRange: () => {},
    }),
  });
  Object.defineProperty(document, "createRange", {
    configurable: true,
    value: () => ({
      setStart: () => {},
      setEnd: () => {},
      getClientRects: () => [],
      getBoundingClientRect: () => makeDomRect(0, 0, 0, 0),
    }),
  });
  document.documentElement.dataset.motion = "off";
  const window = document.defaultView;
  const lists = new Set([
    "listUserQuestions",
    "listApprovalRequests",
    "listConsentRequests",
    "listRegisteredDataFlows",
    "listFileWriteRequests",
  ]);
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) =>
        name in each
          ? each[name as keyof typeof each]
          : lists.has(String(name))
            ? () => Promise.resolve([])
            : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    reportError: () => undefined,
  });
  window.HTMLElement.prototype.showPopover = function showPopover() {
    this.setAttribute("data-popover-open", "true");
  };
  window.HTMLElement.prototype.hidePopover = function hidePopover() {
    this.removeAttribute("data-popover-open");
  };
  window.HTMLElement.prototype.checkVisibility = () => true;
  if (typeof window.HTMLElement.prototype.getClientRects !== "function") {
    Object.defineProperty(window.HTMLElement.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
  const rawMatches = window.HTMLElement.prototype.matches;
  Object.defineProperty(window.HTMLElement.prototype, "matches", {
    configurable: true,
    value(this: HTMLElement, selector: string) {
      if (selector === ":popover-open") return this.hasAttribute("data-popover-open");
      if (selector === ":focus-visible") return false;
      return rawMatches.call(this, selector);
    },
  });

  class FakeResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      resizeCallbacks.push({ target, callback: this.callback });
    }
    unobserve(target: Element) {
      resizeCallbacks = resizeCallbacks.filter(
        (entry) => !(entry.target === target && entry.callback === this.callback),
      );
    }
    disconnect() {
      resizeCallbacks = resizeCallbacks.filter((entry) => entry.callback !== this.callback);
    }
  }

  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    HTMLButtonElement: window.HTMLButtonElement,
    Element: window.Element,
    Event: window.Event,
    FocusEvent: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue = rafQueue.filter((entry) => entry.id !== id);
    },
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
      getPropertyValue: () => "8px",
    }),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);

  container = document.createElement("div", {});
  container.className = "mind-column";
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  editor?.destroy();
  editor = null;
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

interface MarkSnapshot {
  readonly key: string;
  readonly translate: string;
}

function readMarksFrom(host: HTMLElement): MarkSnapshot[] {
  const layer = host.querySelector<HTMLElement>('[data-testid="margin-checks"]');
  if (!layer) return [];
  const out: MarkSnapshot[] = [];
  for (const child of layer.children) {
    if (child instanceof HTMLButtonElement && child.dataset.markKey) {
      out.push({ key: child.dataset.markKey, translate: child.style.translate });
    }
  }
  return out;
}

/**
 * Deterministic flow layout engine over the rendered ProseMirror DOM:
 * - Normal blocks stack top to bottom.
 * - `table` / `comparisonTable` rows place cells side by side (`x = col * colWidth`, row height =
 *   max of cell heights), matching real browser layout.
 * - `.answer-folded` hides its subtree (0 height, empty rects).
 * - Multi-sentence paragraphs offset later spans horizontally by the preceding character count so
 *   in-place edits genuinely move `startLeft`.
 */
function createDomLayout(
  mountedEditor: Editor,
  extraHeightByEl: WeakMap<Element, number>,
  extraHeightById: Map<string, number>,
  extraTopOffsetByEl: WeakMap<Element, number>,
) {
  let spanReads = 0;
  let blockRectReads = 0;
  let coordsReads = 0;
  let editorWidth = EDITOR_WIDTH;
  const rects = new Map<Element, DOMRect>();
  const spanRects = new Map<Element, DOMRect[]>();
  const hiddenEls = new Set<Element>();

  const extraOf = (el: Element): number => {
    let px = extraHeightByEl.get(el) ?? 0;
    const id =
      el.getAttribute("id") ?? el.getAttribute("data-id") ?? el.getAttribute("data-block-id");
    if (id) px += extraHeightById.get(id) ?? 0;
    return px;
  };

  const layoutNode = (
    el: Element,
    x: number,
    y: number,
    width: number,
    hidden: boolean,
  ): number => {
    const isHidden = hidden || el.classList.contains("answer-folded");
    if (isHidden) {
      hiddenEls.add(el);
      rects.set(el, makeDomRect(x, y, 0, 0));
      for (const span of el.querySelectorAll("[data-claim-check]")) {
        hiddenEls.add(span);
        spanRects.set(span, []);
      }
      for (const child of el.children) layoutNode(child, x, y, width, true);
      return 0;
    }

    const tag = el.tagName.toLowerCase();
    if (tag === "table" || el.classList.contains("tableWrapper")) {
      const tableEl = tag === "table" ? el : el.querySelector("table");
      let curY = y + (extraTopOffsetByEl.get(el) ?? 0);
      if (tableEl) {
        const rows = Array.from(tableEl.querySelectorAll("tr"));
        for (const row of rows) {
          const cells = Array.from(row.children).filter(
            (c) => c.tagName.toLowerCase() === "td" || c.tagName.toLowerCase() === "th",
          );
          const colW = cells.length > 0 ? Math.floor(width / cells.length) : width;
          let maxH = ROW_STEP;
          for (let ci = 0; ci < cells.length; ci++) {
            const cell = cells[ci];
            if (!cell) continue;
            const cellX = x + ci * colW;
            let cellY = curY + (extraTopOffsetByEl.get(cell) ?? 0);
            for (const child of cell.children) {
              cellY += layoutNode(child, cellX, cellY, colW, false);
            }
            const cellH = Math.max(ROW_STEP, cellY - curY + extraOf(cell));
            rects.set(cell, makeDomRect(cellX, curY, colW, cellH));
            if (cellH > maxH) maxH = cellH;
          }
          rects.set(row, makeDomRect(x, curY, width, maxH));
          curY += maxH;
        }
        rects.set(tableEl, makeDomRect(x, y, width, Math.max(ROW_STEP, curY - y)));
      }
      const total = Math.max(ROW_STEP, curY - y + extraOf(el));
      rects.set(el, makeDomRect(x, y, width, total));
      return total;
    }

    if (tag === "p" || tag === "pre" || /^h[1-6]$/.test(tag)) {
      const top = y + (extraTopOffsetByEl.get(el) ?? 0);
      const baseH = tag === "pre" ? 64 : ROW_STEP;
      const height = Math.max(ROW_STEP, baseH + extraOf(el));
      rects.set(el, makeDomRect(x, top, width, height));
      let charOffset = 0;
      const walkInline = (node: Node) => {
        if (node.nodeType === 3) {
          charOffset += (node.textContent ?? "").length;
          return;
        }
        if (node instanceof globalThis.Element) {
          if (node.hasAttribute("data-claim-check")) {
            const left = x + Math.min(width - 40, charOffset * 4);
            spanRects.set(node, [makeDomRect(left, top, 120, LINE_HEIGHT)]);
          }
          for (const sub of node.childNodes) walkInline(sub);
        }
      };
      for (const child of el.childNodes) walkInline(child);
      return top - y + height;
    }

    if (el.children.length === 0) {
      const top = y + (extraTopOffsetByEl.get(el) ?? 0);
      const height = Math.max(ROW_STEP, 48 + extraOf(el));
      rects.set(el, makeDomRect(x, top, width, height));
      return top - y + height;
    }

    let curY = y + (extraTopOffsetByEl.get(el) ?? 0);
    for (const child of el.children) {
      curY += layoutNode(child, x, curY, width, false);
    }
    const height = Math.max(ROW_STEP, curY - y + extraOf(el));
    rects.set(el, makeDomRect(x, y, width, height));
    return height;
  };

  let totalHeight = ROW_STEP;

  const recompute = () => {
    rects.clear();
    spanRects.clear();
    hiddenEls.clear();
    const rootDom = mountedEditor.view.dom;
    let curY = 0;
    for (const child of rootDom.children) {
      curY += layoutNode(child, 0, curY, editorWidth, false);
    }
    totalHeight = Math.max(ROW_STEP, curY);
    rects.set(rootDom, makeDomRect(0, 0, editorWidth, totalHeight));

    Object.defineProperty(rootDom, "getBoundingClientRect", {
      configurable: true,
      value: () => makeDomRect(0, 0, editorWidth, totalHeight),
    });

    for (const [el, box] of rects) {
      if (el === rootDom) continue;
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => {
          blockRectReads += 1;
          return box;
        },
      });
    }

    for (const span of rootDom.querySelectorAll("[data-claim-check]")) {
      const boxes = spanRects.get(span) ?? [];
      Object.defineProperty(span, "getClientRects", {
        configurable: true,
        value: () => {
          spanReads += 1;
          return boxes;
        },
      });
    }

    mountedEditor.view.coordsAtPos = (pos: number) => {
      coordsReads += 1;
      const domPos = mountedEditor.view.domAtPos(pos);
      let node: Node | null = domPos.node;
      while (node && node !== rootDom) {
        if (node instanceof globalThis.Element) {
          if (hiddenEls.has(node)) return { top: 0, bottom: 0, left: 0, right: 0 };
          const sBoxes = spanRects.get(node);
          if (sBoxes) {
            const first = sBoxes[0];
            return first
              ? { top: first.top, bottom: first.bottom, left: first.left, right: first.right }
              : { top: 0, bottom: 0, left: 0, right: 0 };
          }
          const b = rects.get(node);
          if (b) return { top: b.top, bottom: b.top + LINE_HEIGHT, left: b.left, right: b.right };
        }
        node = node.parentNode;
      }
      return { top: 0, bottom: LINE_HEIGHT, left: 0, right: 120 };
    };
  };

  recompute();
  mountedEditor.on("transaction", () => {
    recompute();
  });

  return {
    recompute,
    totalHeight: () => totalHeight,
    setWidth: (w: number) => {
      editorWidth = w;
    },
    resetCounters: () => {
      spanReads = 0;
      blockRectReads = 0;
      coordsReads = 0;
    },
    counts: () => ({ spanReads, blockRectReads, coordsReads }),
  };
}

async function mountEditorWithMargin(content: JSONContent[]) {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    settings: { language: "en", user: { personId: "person" }, device: {} },
    documents: [],
    groups: [],
  } as never);
  const { useChecks } = await import("../../src/renderer/src/checks");
  useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });

  const editorHost = globalThis.document.createElement("div");
  container.append(editorHost);
  const mountedEditor = new Editor({
    element: editorHost,
    extensions: [...noteExtensions(), ClaimChecks, QuestionFold.configure({ mindId: MIND_ID })],
    content: { type: "doc", content },
  });
  editor = mountedEditor;

  const extraHeightByEl = new WeakMap<Element, number>();
  const extraHeightById = new Map<string, number>();
  const extraTopOffsetByEl = new WeakMap<Element, number>();
  const layout = createDomLayout(
    mountedEditor,
    extraHeightByEl,
    extraHeightById,
    extraTopOffsetByEl,
  );

  Object.defineProperty(container, "getBoundingClientRect", {
    configurable: true,
    value: () => makeDomRect(0, 0, 1100, layout.totalHeight()),
  });

  const marginPath = "../../src/renderer/src/editor/MarginChecks.tsx";
  const { MarginChecks }: { MarginChecks: ComponentType<Record<string, unknown>> } = await import(
    marginPath
  );
  const ctxPath = "../../src/renderer/src/editor/mindContext.ts";
  const { MindIdContext } = await import(ctxPath);

  const doc = new Y.Doc();
  const mountFreshMargin = async () => {
    const host = globalThis.document.createElement("div");
    container.append(host);
    const mRoot = createRoot(host);
    await act(() => {
      mRoot.render(
        createElement(
          MindIdContext.Provider,
          { value: MIND_ID },
          createElement(MarginChecks, { editor: mountedEditor, mind: { id: MIND_ID, doc } }),
        ),
      );
    });
    const layer = host.querySelector<HTMLElement>('[data-testid="margin-checks"]');
    if (layer) {
      Object.defineProperty(layer, "getBoundingClientRect", {
        configurable: true,
        value: () => makeDomRect(0, 0, EDITOR_WIDTH, layout.totalHeight()),
      });
    }
    await act(() => {
      layout.recompute();
      flushRafs();
      vi.advanceTimersByTime(200);
      layout.recompute();
      flushRafs();
    });
    return {
      host,
      unmount: async () => {
        await act(() => mRoot.unmount());
        host.remove();
      },
    };
  };

  const live = await mountFreshMargin();
  // Prime domRect in ResizeObserver with initial height (as Chromium delivers on observe()).
  await act(() => {
    triggerResize(mountedEditor.view.dom);
    flushRafs();
  });

  const translateTopOf = (key: string): number => {
    const btn = live.host.querySelector<HTMLButtonElement>(`button[data-mark-key="${key}"]`);
    if (!btn) throw new Error(`Missing button for ${key}`);
    const match = /\s(-?\d+(?:\.\d+)?)px$/.exec(btn.style.translate);
    if (!match) throw new Error(`Unexpected translate for ${key}: ${btn.style.translate}`);
    return Number(match[1]);
  };

  const verifyMatchesFreshFullMeasure = async (label: string) => {
    const actual = readMarksFrom(live.host);
    const fresh = await mountFreshMargin();
    try {
      const expected = readMarksFrom(fresh.host);
      expect(actual, label).toEqual(expected);
    } finally {
      await fresh.unmount();
    }
  };

  return {
    editor: mountedEditor,
    layout,
    extraHeightByEl,
    extraHeightById,
    extraTopOffsetByEl,
    translateTopOf,
    liveHost: live.host,
    verifyMatchesFreshFullMeasure,
    unmount: async () => {
      await live.unmount();
      mountedEditor.destroy();
      editorHost.remove();
      if (editor === mountedEditor) editor = null;
    },
  };
}

function checkedPara(
  index: number,
  prefix = "Paragraph",
  extraSecondSentence = false,
): JSONContent {
  const id = `check-${index}`;
  const text = `${prefix} ${index} verified figure is ${100 + index} units.`;
  const content: JSONContent[] = [
    { type: "text", text, marks: [{ type: CLAIM_CHECK_MARK, attrs: makeCheck(id, index, text) }] },
  ];
  if (extraSecondSentence) {
    const second = ` Second claim ${index} holds.`;
    content.push({
      type: "text",
      text: second,
      marks: [{ type: CLAIM_CHECK_MARK, attrs: makeCheck(`${id}-b`, index + 1, second) }],
    });
  }
  return {
    type: "paragraph",
    attrs: { id: `block-${index}` },
    content,
  };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("MarginChecks table fallback, kept touched blocks, and random full-measure equivalence (#1741)", () => {
  // protects=a late picture growing cell A in a checked two-column table falls back to a full measure so cell B's marks stay beside their sentences (#1741); fails_when=heightShift binary-searches across table cells and shifts cell B by cell A's growth
  test("late picture growing cell A in a two-column table leaves cell B's marks in place", async () => {
    const range = (a: number, b: number) =>
      Array.from({ length: b - a }, (_, k) => checkedPara(a + k));
    const h = await mountEditorWithMargin([
      ...range(0, 100),
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: range(100, 105) },
              { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: range(105, 110) },
            ],
          },
        ],
      },
      ...range(110, 210),
    ]);
    try {
      const keys = [99, 100, 104, 105, 107, 109, 110, 209].map((k) => `check-${k}`);
      const before = Object.fromEntries(keys.map((k) => [k, h.translateTopOf(k)]));
      const cellA = h.editor.view.dom.querySelector("td");
      if (!cellA) throw new Error("Missing cell A");
      h.extraTopOffsetByEl.set(cellA, 80);
      h.layout.recompute();

      await act(() => {
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      const after = Object.fromEntries(keys.map((k) => [k, h.translateTopOf(k)]));
      expect(after["check-99"]).toBe(before["check-99"]);
      expect(after["check-100"]).toBe((before["check-100"] ?? 0) + 80);
      expect(after["check-104"]).toBe((before["check-104"] ?? 0) + 80);
      expect(after["check-105"]).toBe(before["check-105"]);
      expect(after["check-107"]).toBe(before["check-107"]);
      expect(after["check-109"]).toBe(before["check-109"]);
      expect(after["check-110"]).toBe((before["check-110"] ?? 0) + 80);
      expect(after["check-209"]).toBe((before["check-209"] ?? 0) + 80);
      await h.verifyMatchesFreshFullMeasure("late picture in table cell A");
    } finally {
      await h.unmount();
    }
  });

  // protects=pasting a new paragraph at the top of cell A in a checked two-column table leaves cell B's marks in place (#1741); fails_when=structural heightShift shifts cell B's marks down with cell A
  test("pasting a new paragraph at the top of cell A leaves cell B's marks in place", async () => {
    const range = (a: number, b: number) =>
      Array.from({ length: b - a }, (_, k) => checkedPara(a + k));
    const h = await mountEditorWithMargin([
      ...range(0, 100),
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: range(100, 105) },
              { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: range(105, 110) },
            ],
          },
        ],
      },
      ...range(110, 210),
    ]);
    try {
      const keys = [99, 100, 105, 107, 109, 110, 209].map((k) => `check-${k}`);
      const before = Object.fromEntries(keys.map((k) => [k, h.translateTopOf(k)]));
      let pos = 0;
      for (let i = 0; i < 100; i++) pos += h.editor.state.doc.child(i).nodeSize;
      const inCellA = pos + 3;
      const paragraphType = h.editor.state.schema.nodes.paragraph;
      if (!paragraphType) throw new Error("Missing paragraph node");
      const added = paragraphType.create(null, h.editor.state.schema.text("Pasted line."));

      await act(() => {
        h.editor.view.dispatch(h.editor.state.tr.insert(inCellA, added));
        h.layout.recompute();
        flushRafs();
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      const after = Object.fromEntries(keys.map((k) => [k, h.translateTopOf(k)]));
      expect(after["check-99"]).toBe(before["check-99"]);
      expect(after["check-100"]).toBe((before["check-100"] ?? 0) + ROW_STEP);
      expect(after["check-105"]).toBe(before["check-105"]);
      expect(after["check-107"]).toBe(before["check-107"]);
      expect(after["check-109"]).toBe(before["check-109"]);
      expect(after["check-110"]).toBe((before["check-110"] ?? 0) + ROW_STEP);
      expect(after["check-209"]).toBe((before["check-209"] ?? 0) + ROW_STEP);
      await h.verifyMatchesFreshFullMeasure("paste paragraph in table cell A");
    } finally {
      await h.unmount();
    }
  });

  // protects=a comparison table with claims in side-by-side cells falls back to a full measure when cell A grows (#1741); fails_when=comparison tables bypass the side-by-side structure guard
  test("comparison table growth in cell A keeps cell B's marks in place", async () => {
    const range = (a: number, b: number) =>
      Array.from({ length: b - a }, (_, k) => checkedPara(a + k));
    const h = await mountEditorWithMargin([
      ...range(0, 20),
      {
        type: COMPARISON_TABLE_NODE,
        content: [
          {
            type: COMPARISON_ROW_NODE,
            content: [
              { type: COMPARISON_CELL_NODE, content: range(20, 23) },
              { type: COMPARISON_CELL_NODE, content: range(23, 26) },
            ],
          },
        ],
      },
      ...range(26, 46),
    ]);
    try {
      const before23 = h.translateTopOf("check-23");
      const before26 = h.translateTopOf("check-26");
      const cellA = h.editor.view.dom.querySelector(`td[data-type="${COMPARISON_CELL_NODE}"]`);
      if (!cellA) throw new Error("Missing comparison cell A");
      h.extraTopOffsetByEl.set(cellA, 64);
      h.layout.recompute();

      await act(() => {
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      expect(h.translateTopOf("check-23")).toBe(before23);
      expect(h.translateTopOf("check-26")).toBe(before26 + 64);
      await h.verifyMatchesFreshFullMeasure("comparison table cell A growth");
    } finally {
      await h.unmount();
    }
  });

  // protects=structural changes keep earlier touched blocks in the same frame as excluded ranges so an edited block's horizontal mark movement is never skipped by the shortcut (#1741); fails_when=the structural branch clears touched before measure() runs
  test("in-place edit plus block insert in one frame keeps the edited block excluded and bounded", async () => {
    const content = Array.from({ length: 140 }, (_, i) => checkedPara(i, "Paragraph", i === 30));
    const h = await mountEditorWithMargin(content);
    try {
      let pos30 = 0;
      for (let i = 0; i < 30; i++) pos30 += h.editor.state.doc.child(i).nodeSize;
      let pos100 = 0;
      for (let i = 0; i < 100; i++) pos100 += h.editor.state.doc.child(i).nodeSize;
      const paragraphType = h.editor.state.schema.nodes.paragraph;
      if (!paragraphType) throw new Error("Missing paragraph node");
      const added = paragraphType.create(null, h.editor.state.schema.text("Inserted block."));

      h.layout.resetCounters();
      await act(() => {
        // Two changes in ONE frame: inline edit in paragraph 30 (height unchanged, moves check-30-b
        // horizontally) followed by a structural insert at paragraph 100.
        h.editor.view.dispatch(h.editor.state.tr.insertText("Expanded prefix words ", pos30 + 1));
        const mapped100 = pos100 + "Expanded prefix words ".length;
        h.editor.view.dispatch(h.editor.state.tr.insert(mapped100, added));
        h.layout.recompute();
        flushRafs();
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      const { spanReads, coordsReads } = h.layout.counts();
      expect(spanReads + coordsReads).toBeLessThanOrEqual(25);
      await h.verifyMatchesFreshFullMeasure("in-place edit + structural insert in one frame");
    } finally {
      await h.unmount();
    }
  });

  // protects=shortcut output matches a fresh full measure mark-for-mark across randomized Notes with tables, nested lists, pictures, folds, code blocks and Chinese under one and two changes per frame (#1741); fails_when=any mark diverges from full measure
  test("random differential comparison against full measure across rich Notes with 1 and 2 changes per frame", async () => {
    const rand = mulberry32(4414_2026);
    let shortcutHits = 0;

    for (let trial = 0; trial < 42; trial++) {
      const hasTable = trial % 3 === 0;
      const tableChecked = hasTable && trial % 6 === 0;
      const useComparison = tableChecked && trial % 12 === 0;
      const content: JSONContent[] = [];
      let checkIndex = 0;

      const nextPara = (chinese: boolean, twoSentences = false): JSONContent => {
        const idx = checkIndex++;
        const id = `t${trial}-c${idx}`;
        const text = chinese
          ? `第 ${idx + 1} 条核对记录确认数据为 ${100 + idx} 万元。`
          : `Section ${idx + 1} confirms figure ${100 + idx}.`;
        const inline: JSONContent[] = [
          {
            type: "text",
            text,
            marks: [{ type: CLAIM_CHECK_MARK, attrs: makeCheck(id, idx, text) }],
          },
        ];
        if (twoSentences) {
          const second = chinese
            ? `补充说明 ${idx + 1} 一致。`
            : ` Second note ${idx + 1} matches.`;
          inline.push({
            type: "text",
            text: second,
            marks: [{ type: CLAIM_CHECK_MARK, attrs: makeCheck(`${id}-b`, idx + 1, second) }],
          });
        }
        return { type: "paragraph", attrs: { id: `t${trial}-p${idx}` }, content: inline };
      };

      const blockCount = 36 + Math.floor(rand() * 14);
      let tableInserted = false;
      for (let b = 0; b < blockCount; b++) {
        const roll = rand();
        if (hasTable && !tableInserted && b === Math.floor(blockCount / 2)) {
          tableInserted = true;
          if (useComparison) {
            content.push({
              type: COMPARISON_TABLE_NODE,
              content: [
                {
                  type: COMPARISON_ROW_NODE,
                  content: [
                    {
                      type: COMPARISON_CELL_NODE,
                      content: [nextPara(rand() < 0.4), nextPara(rand() < 0.4)],
                    },
                    {
                      type: COMPARISON_CELL_NODE,
                      content: [nextPara(rand() < 0.4), nextPara(rand() < 0.4)],
                    },
                  ],
                },
              ],
            });
          } else {
            const makeCell = (checked: boolean): JSONContent => ({
              type: "tableCell",
              attrs: { colspan: 1, rowspan: 1 },
              content: checked
                ? [nextPara(rand() < 0.4), nextPara(rand() < 0.4)]
                : [{ type: "paragraph", content: [{ type: "text", text: "Unchecked cell." }] }],
            });
            content.push({
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [makeCell(tableChecked), makeCell(tableChecked)],
                },
              ],
            });
          }
        } else if (roll < 0.1) {
          // Nested bullet list with Chinese and English claims.
          content.push({
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [
                  nextPara(rand() < 0.5),
                  {
                    type: "bulletList",
                    content: [{ type: "listItem", content: [nextPara(rand() < 0.5)] }],
                  },
                ],
              },
            ],
          });
        } else if (roll < 0.16) {
          content.push({
            type: "codeBlock",
            content: [{ type: "text", text: `const total_${b} = ${b * 10};` }],
          });
        } else if (roll < 0.22) {
          content.push({
            type: "picture",
            attrs: { src: "data:image/png;base64,iVBORw0KGgo=", alt: `Figure ${b}` },
          });
        } else if (roll < 0.28) {
          const qId = `q-${trial}-${b}`;
          content.push(
            {
              type: QUESTION_BLOCK,
              attrs: { id: qId },
              content: [{ type: "text", text: `Question ${b}?` }],
            },
            {
              type: ANSWER_BLOCK,
              attrs: { id: `a-${trial}-${b}`, questionId: qId },
              content: [nextPara(rand() < 0.5), nextPara(rand() < 0.5)],
            },
          );
        } else {
          content.push(nextPara(rand() < 0.45, rand() < 0.2));
        }
      }

      const h = await mountEditorWithMargin(content);
      try {
        const applyChange = (kind: number) => {
          const doc = h.editor.state.doc;
          const paragraphType = h.editor.state.schema.nodes.paragraph;
          if (!paragraphType) throw new Error("Missing paragraph node");
          const topCount = doc.childCount;
          if (topCount < 4) return;

          if (kind === 0) {
            // External growth (picture load or table cell A growth).
            const cell = h.editor.view.dom.querySelector("td");
            if (cell && rand() < 0.7) {
              h.extraTopOffsetByEl.set(cell, (h.extraTopOffsetByEl.get(cell) ?? 0) + 64);
            } else {
              const targetIdx = Math.floor(rand() * topCount);
              const dom = h.editor.view.dom.children[targetIdx];
              if (dom) h.extraHeightByEl.set(dom, (h.extraHeightByEl.get(dom) ?? 0) + 48);
            }
          } else if (kind === 1) {
            // Insert a new block (inside cell A if table present and chosen, else top-level).
            const cellOffset = (() => {
              let pos = 0;
              for (let i = 0; i < doc.childCount; i++) {
                const child = doc.child(i);
                if (child.type.name === "table") return pos + 3;
                pos += child.nodeSize;
              }
              return null;
            })();
            const insertAt =
              cellOffset !== null && rand() < 0.5
                ? cellOffset
                : (() => {
                    const idx = 1 + Math.floor(rand() * (topCount - 2));
                    let pos = 0;
                    for (let i = 0; i < idx; i++) pos += doc.child(i).nodeSize;
                    return pos;
                  })();
            const added = paragraphType.create(
              null,
              h.editor.state.schema.text("新增段落 Added paragraph."),
            );
            h.editor.view.dispatch(h.editor.state.tr.insert(insertAt, added));
          } else if (kind === 2) {
            // Delete a top-level paragraph.
            const candidates: { from: number; to: number }[] = [];
            let pos = 0;
            for (let i = 0; i < doc.childCount; i++) {
              const child = doc.child(i);
              if (child.type.name === "paragraph" && i > 0 && i < doc.childCount - 1) {
                candidates.push({ from: pos, to: pos + child.nodeSize });
              }
              pos += child.nodeSize;
            }
            const pick = candidates[Math.floor(rand() * candidates.length)];
            if (pick) h.editor.view.dispatch(h.editor.state.tr.delete(pick.from, pick.to));
          } else if (kind === 3 || kind === 4) {
            // Edit a top-level paragraph (kind 3 = same height / startLeft move; kind 4 = height change).
            const candidates: { pos: number; idx: number }[] = [];
            let pos = 0;
            for (let i = 0; i < doc.childCount; i++) {
              const child = doc.child(i);
              if (child.type.name === "paragraph" && child.textContent.length > 4) {
                candidates.push({ pos, idx: i });
              }
              pos += child.nodeSize;
            }
            const pick = candidates[Math.floor(rand() * candidates.length)];
            if (pick) {
              h.editor.view.dispatch(h.editor.state.tr.insertText("Edited ", pick.pos + 1));
              if (kind === 4) {
                const dom = h.editor.view.dom.children[pick.idx];
                if (dom) {
                  const delta = rand() < 0.7 ? 48 : -16;
                  h.extraHeightByEl.set(
                    dom,
                    Math.max(0, (h.extraHeightByEl.get(dom) ?? 0) + delta),
                  );
                }
              }
            }
          } else if (kind === 5) {
            // Toggle a real QuestionFold on a Question block if present.
            let qId: string | null = null;
            doc.forEach((node) => {
              if (
                qId === null &&
                node.type.name === QUESTION_BLOCK &&
                typeof node.attrs.id === "string"
              ) {
                qId = node.attrs.id;
              }
            });
            if (qId !== null) {
              toggleFold(h.editor, qId);
            } else {
              const dom = h.editor.view.dom.children[Math.floor(topCount / 2)];
              if (dom) h.extraHeightByEl.set(dom, (h.extraHeightByEl.get(dom) ?? 0) + 32);
            }
          } else {
            // Single transaction with two disjoint block inserts.
            const idxA = Math.max(1, Math.floor(topCount * 0.25));
            const idxB = Math.max(idxA + 2, Math.floor(topCount * 0.75));
            let posA = 0;
            for (let i = 0; i < idxA; i++) posA += doc.child(i).nodeSize;
            let posB = 0;
            for (let i = 0; i < idxB; i++) posB += doc.child(i).nodeSize;
            const pA = paragraphType.create(null, h.editor.state.schema.text("First disjoint."));
            const pB = paragraphType.create(null, h.editor.state.schema.text("Second disjoint."));
            const tr = h.editor.state.tr.insert(posA, pA);
            tr.insert(tr.mapping.map(posB), pB);
            h.editor.view.dispatch(tr);
          }
        };

        // Step A: one change in a frame.
        const oneKind = trial % 6;
        h.layout.resetCounters();
        await act(() => {
          applyChange(oneKind);
          h.layout.recompute();
          flushRafs();
          triggerResize(h.editor.view.dom);
          flushRafs();
          vi.advanceTimersByTime(200);
          flushRafs();
        });
        if (!tableChecked && (oneKind === 0 || oneKind === 1)) {
          const { spanReads, coordsReads } = h.layout.counts();
          if (spanReads + coordsReads <= 20) shortcutHits += 1;
        }
        await h.verifyMatchesFreshFullMeasure(`trial ${trial} single change (kind=${oneKind})`);

        // Step B: two changes in ONE frame (before flushRafs), including opposite-sign pairs.
        const kindA = (trial * 2) % 7;
        const kindB = trial % 5 === 0 ? 2 : (trial * 3 + 1) % 6;
        await act(() => {
          applyChange(kindA);
          applyChange(kindB);
          h.layout.recompute();
          flushRafs();
          triggerResize(h.editor.view.dom);
          flushRafs();
          vi.advanceTimersByTime(200);
          flushRafs();
        });
        await h.verifyMatchesFreshFullMeasure(
          `trial ${trial} two changes in one frame (kinds=${kindA},${kindB})`,
        );
      } finally {
        await h.unmount();
      }
    }

    expect(shortcutHits).toBeGreaterThan(0);
  }, 60_000);
});
