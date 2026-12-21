/**
 * Verifies that a height-only change in a 210-mark Note (paste, Undo, or a ResizeObserver height
 * callback with nothing touched) rereads only a bounded number of boxes instead of wiping `boxes`,
 * reading all 210 spans, and firing the 150 ms full-DOM warm sweep (#1741, #3943).
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { CLAIM_CHECK_MARK, type ClaimCheckAttributes } from "../../src/core/api";
import { ClaimChecks } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const MIND_ID = "mind-height-resize";
const MARK_COUNT = 210;
const LINE_HEIGHT = 24;
const ROW_STEP = 32;
const EDITOR_WIDTH = 680;

const makeCheck = (index: number, text: string): ClaimCheckAttributes => ({
  id: `check-${index}`,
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
    if (entry.target === target) {
      entry.callback([], {} as ResizeObserver);
    }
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

async function mount210Marks() {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    settings: { language: "en", user: { personId: "person" }, device: {} },
    documents: [],
    groups: [],
  } as never);
  const { useChecks } = await import("../../src/renderer/src/checks");
  useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });

  const content: JSONContent[] = Array.from({ length: MARK_COUNT }, (_, i) => {
    const text = `Paragraph ${i} verified figure is ${100 + i} units.`;
    return {
      type: "paragraph",
      attrs: { id: `block-${i}` },
      content: [
        {
          type: "text",
          text,
          marks: [{ type: CLAIM_CHECK_MARK, attrs: makeCheck(i, text) }],
        },
      ],
    };
  });

  const editorHost = globalThis.document.createElement("div");
  container.append(editorHost);
  const mountedEditor = new Editor({
    element: editorHost,
    extensions: [...noteExtensions(), ClaimChecks],
    content: { type: "doc", content },
  });
  editor = mountedEditor;

  // Simulated vertical geometry: each paragraph i has height heights[i] and top = sum of heights[0..i-1].
  const heights = Array.from({ length: MARK_COUNT }, () => ROW_STEP);
  let extraGapAfter: { index: number; px: number } | null = null;
  let editorWidth = EDITOR_WIDTH;
  let spanReads = 0;
  let paragraphRectReads = 0;
  let coordsReads = 0;

  const topOf = (index: number): number => {
    let y = 0;
    for (let i = 0; i < index; i++) {
      y += heights[i] ?? ROW_STEP;
      if (extraGapAfter && i === extraGapAfter.index) y += extraGapAfter.px;
    }
    return y;
  };

  const totalHeight = (): number => {
    let h = 0;
    for (let i = 0; i < heights.length; i++) h += heights[i] ?? ROW_STEP;
    if (extraGapAfter) h += extraGapAfter.px;
    return h;
  };

  const paragraphs = () => Array.from(editor?.view.dom.querySelectorAll("p") ?? []);

  const installGeometry = () => {
    const editorDom = editor?.view.dom;
    if (!editorDom) return;
    Object.defineProperty(editorDom, "getBoundingClientRect", {
      configurable: true,
      value: () => makeDomRect(0, 0, editorWidth, totalHeight()),
    });
    const ps = paragraphs();
    ps.forEach((p, idx) => {
      Object.defineProperty(p, "getBoundingClientRect", {
        configurable: true,
        value: () => {
          paragraphRectReads++;
          return makeDomRect(0, topOf(idx), editorWidth, heights[idx] ?? ROW_STEP);
        },
      });
      for (const span of p.querySelectorAll<HTMLElement>("[data-claim-check]")) {
        Object.defineProperty(span, "getClientRects", {
          configurable: true,
          value: () => {
            spanReads++;
            return [makeDomRect(0, topOf(idx), 200, LINE_HEIGHT)];
          },
        });
      }
    });
    const view = editor?.view;
    if (view) {
      view.coordsAtPos = (pos: number) => {
        coordsReads++;
        const $p = view.state.doc.resolve(pos);
        const idx = Math.max(0, Math.min(MARK_COUNT - 1, $p.index(0)));
        const y = topOf(idx);
        return { top: y, bottom: y + LINE_HEIGHT, left: 0, right: 200 };
      };
    }
  };

  installGeometry();

  // Mount MarginChecks into a sibling layer inside .mind-column with realistic box width.
  const marginHost = globalThis.document.createElement("div");
  container.append(marginHost);
  Object.defineProperty(container, "getBoundingClientRect", {
    configurable: true,
    value: () => makeDomRect(0, 0, 1100, totalHeight()),
  });

  const marginPath = "../../src/renderer/src/editor/MarginChecks.tsx";
  const { MarginChecks }: { MarginChecks: ComponentType<Record<string, unknown>> } = await import(
    marginPath
  );
  const ctxPath = "../../src/renderer/src/editor/mindContext.ts";
  const { MindIdContext } = await import(ctxPath);

  const doc = new Y.Doc();
  const marginRoot = createRoot(marginHost);
  await act(() => {
    marginRoot.render(
      createElement(
        MindIdContext.Provider,
        { value: MIND_ID },
        createElement(MarginChecks, { editor, mind: { id: MIND_ID, doc } }),
      ),
    );
  });

  const layer = marginHost.querySelector<HTMLElement>('[data-testid="margin-checks"]');
  if (layer) {
    Object.defineProperty(layer, "getBoundingClientRect", {
      configurable: true,
      value: () => makeDomRect(0, 0, EDITOR_WIDTH, totalHeight()),
    });
  }

  // Initial layout measure + 150 ms warmBoxesTimer so steady-state boxes are populated.
  await act(() => {
    flushRafs();
    vi.advanceTimersByTime(200);
    flushRafs();
  });

  // Prime domRect in ResizeObserver with the initial height (as Chromium delivers on observe()).
  await act(() => {
    triggerResize(mountedEditor.view.dom);
    flushRafs();
  });

  const translateTopOf = (index: number): number => {
    const btn = marginHost.querySelector<HTMLButtonElement>(
      `button[data-mark-key="check-${index}"]`,
    );
    if (!btn) throw new Error(`Missing button for check-${index}`);
    const match = /\s(-?\d+(?:\.\d+)?)px$/.exec(btn.style.translate);
    if (!match) throw new Error(`Unexpected translate for check-${index}: ${btn.style.translate}`);
    return Number(match[1]);
  };

  const resetCounters = () => {
    spanReads = 0;
    paragraphRectReads = 0;
    coordsReads = 0;
  };

  return {
    editor: mountedEditor,
    heights,
    setExtraGap: (gap: { index: number; px: number } | null) => {
      extraGapAfter = gap;
    },
    setEditorWidth: (w: number) => {
      editorWidth = w;
    },
    reinstallSpanGeometry: installGeometry,
    translateTopOf,
    resetCounters,
    counts: () => ({ spanReads, paragraphRectReads, coordsReads }),
    unmount: async () => {
      await act(() => marginRoot.unmount());
    },
  };
}

describe("MarginChecks height-only resize and paste cost (#1741)", () => {
  // protects=a ResizeObserver height-only change with nothing touched rereads only a bounded number of boxes, not all 210 spans, and does not wipe boxes or run the 150ms warm sweep (#1741); fails_when=ResizeObserver calls request() (all=true) on height-only change with touched.size===0
  test("ResizeObserver height-only change with nothing touched rereads bounded boxes, not 210", async () => {
    const h = await mount210Marks();
    try {
      const before104 = h.translateTopOf(104);
      const before105 = h.translateTopOf(105);
      const before209 = h.translateTopOf(209);

      h.resetCounters();
      // External height growth between paragraph 104 and 105 (nothing in `touched`), width unchanged.
      h.setExtraGap({ index: 104, px: 80 });
      await act(() => {
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      const { spanReads, paragraphRectReads, coordsReads } = h.counts();
      expect(spanReads + coordsReads).toBeLessThanOrEqual(20);
      // Warm sweep would read getBoundingClientRect() on all 210 paragraphs; boxes must stay intact.
      expect(paragraphRectReads).toBeLessThanOrEqual(10);
      expect(h.translateTopOf(104)).toBe(before104);
      expect(h.translateTopOf(105)).toBe(before105 + 80);
      expect(h.translateTopOf(209)).toBe(before209 + 80);
    } finally {
      await h.unmount();
    }
  });

  // protects=pasting into paragraph 105 of a 210-mark Note followed by ResizeObserver and Undo rereads a bounded number of boxes and keeps boxes warm (#1741); fails_when=paste/Undo triggers a full 210-span re-measure or 150ms warm sweep
  test("paste into a 210-mark Note followed by ResizeObserver and Undo stays bounded", async () => {
    const h = await mount210Marks();
    try {
      const before104 = h.translateTopOf(104);
      const before106 = h.translateTopOf(106);
      const before209 = h.translateTopOf(209);

      // Find end of paragraph 105 in the document.
      let pos = 0;
      for (let i = 0; i < 105; i++) pos += h.editor.state.doc.child(i).nodeSize;
      const endOf105 = pos + h.editor.state.doc.child(105).nodeSize - 1;
      const inserted = " Added three sentences that wrap onto four new lines in this paragraph.";

      h.resetCounters();
      h.heights[105] = ROW_STEP + 96;
      await act(() => {
        h.editor.view.dispatch(h.editor.state.tr.insertText(inserted, endOf105));
        h.reinstallSpanGeometry();
        flushRafs();
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      const afterPaste = h.counts();
      expect(afterPaste.spanReads + afterPaste.coordsReads).toBeLessThanOrEqual(20);
      expect(afterPaste.paragraphRectReads).toBeLessThanOrEqual(10);
      expect(h.translateTopOf(104)).toBe(before104);
      expect(h.translateTopOf(106)).toBe(before106 + 96);
      expect(h.translateTopOf(209)).toBe(before209 + 96);

      // Undo: shrink paragraph 105 back by 96 px; boxes must still be warm so Undo stays bounded.
      h.resetCounters();
      h.heights[105] = ROW_STEP;
      await act(() => {
        h.editor.view.dispatch(h.editor.state.tr.delete(endOf105, endOf105 + inserted.length));
        h.reinstallSpanGeometry();
        flushRafs();
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      const afterUndo = h.counts();
      expect(afterUndo.spanReads + afterUndo.coordsReads).toBeLessThanOrEqual(20);
      expect(afterUndo.paragraphRectReads).toBeLessThanOrEqual(10);
      expect(h.translateTopOf(104)).toBe(before104);
      expect(h.translateTopOf(106)).toBe(before106);
      expect(h.translateTopOf(209)).toBe(before209);
    } finally {
      await h.unmount();
    }
  });

  // protects=a multi-paragraph paste inserting a new block in a 210-mark Note stays bounded when width is unchanged (#1741); fails_when=textBlocksChanged returning null forces a full 210-span re-measure
  test("inserting a new paragraph in the middle of a 210-mark Note stays bounded", async () => {
    const h = await mount210Marks();
    try {
      const before104 = h.translateTopOf(104);
      const before105 = h.translateTopOf(105);
      const before209 = h.translateTopOf(209);

      // Insert a new unchecked paragraph right before paragraph 105.
      let posBefore105 = 0;
      for (let i = 0; i < 105; i++) posBefore105 += h.editor.state.doc.child(i).nodeSize;
      const paragraphType = h.editor.state.schema.nodes.paragraph;
      if (!paragraphType) throw new Error("Missing paragraph node");
      const newPara = paragraphType.create(
        null,
        h.editor.state.schema.text("Pasted new paragraph."),
      );

      h.resetCounters();
      h.heights.splice(105, 0, 64);
      await act(() => {
        h.editor.view.dispatch(h.editor.state.tr.insert(posBefore105, newPara));
        h.reinstallSpanGeometry();
        flushRafs();
        triggerResize(h.editor.view.dom);
        flushRafs();
        vi.advanceTimersByTime(200);
        flushRafs();
      });

      const { spanReads, paragraphRectReads, coordsReads } = h.counts();
      expect(spanReads + coordsReads).toBeLessThanOrEqual(20);
      expect(paragraphRectReads).toBeLessThanOrEqual(10);
      expect(h.translateTopOf(104)).toBe(before104);
      expect(h.translateTopOf(105)).toBe(before105 + 64);
      expect(h.translateTopOf(209)).toBe(before209 + 64);
    } finally {
      await h.unmount();
    }
  });

  // protects=a width change in ResizeObserver still performs a full re-measure so wrapped lines move every mark (#1741); fails_when=width change mistakenly takes the height-only shortcut
  test("width change still re-measures all 210 marks accurately", async () => {
    const h = await mount210Marks();
    try {
      const before209 = h.translateTopOf(209);
      h.resetCounters();
      h.setEditorWidth(520);
      for (let i = 0; i < h.heights.length; i++) h.heights[i] = ROW_STEP + 16;

      await act(() => {
        triggerResize(h.editor.view.dom);
        flushRafs();
      });

      expect(h.translateTopOf(209)).toBe(before209 + 209 * 16);
    } finally {
      await h.unmount();
    }
  });
});
