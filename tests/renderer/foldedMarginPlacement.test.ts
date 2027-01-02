/**
 * Protects folded-margin check mark placement across every inline split and inline atom:
 * 1. Citation in the middle
 * 2. Two Citations
 * 3. Citation last before the full stop, and Citation at the very end
 * 4. Footnote mark (in the sentence and checked inside a footnote)
 * 5. Number chip (CalculatedFigure, in the middle and at the very end)
 * 6. Bold in the middle
 * 7. Sentence over three lines
 * 8. Sentence in a table cell
 * Plus a check split across two sentences by Enter, both full-measure (`!keepBoxes`) and
 * changed-block (`keepBoxes`) passes, and unfolded mode unchanged.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  FOOTNOTE_NODE,
} from "../../src/core/api";
import { CitationNumbers } from "../../src/renderer/src/editor/citationNumbers";
import { ClaimChecks } from "../../src/renderer/src/editor/claimChecks";
import { readClaimLiveBox } from "../../src/renderer/src/editor/marginLiveBox";
import {
  endOfSentence,
  MARK_HEIGHT,
  startOfSentence,
} from "../../src/renderer/src/editor/marginMarks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { checkForFootnote } from "../../src/shared/footnoteChecks";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { Q1 } from "../helpers/calculatedCharts";

const MIND_ID = "mind-folded-placement";
const CHAR_W = 8;
const ATOM_W = 28;
const LINE_H = 22;
const BLOCK_GAP = 10;
const LINE_W = 360;
const INLINE_GAP = 4;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const makeCheck = (id: string, text: string): ClaimCheckAttributes => ({
  id,
  request: "req-1",
  action: "check-against-documents",
  state: "contradicted",
  text,
  evidence: null,
  says: "Source differs.",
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
  checkedAt: "2027-01-01T00:00:00.000Z",
});

const citationNode = (quote: string): JSONContent => ({
  type: CITATION_NODE,
  attrs: {
    documentId: "doc-1",
    documentName: "Harbour report",
    contentHash: "hash-1",
    quote,
    check: "found",
    checkReason: null,
  },
});

const figureNode = (n: string, claimCheck?: ClaimCheckAttributes): JSONContent => ({
  type: CALCULATED_FIGURE_NODE,
  attrs: {
    id: `fig-${n}`,
    analysisId: null,
    figure: {
      label: `Growth ${n}`,
      formula: "q1",
      inputs: [Q1],
      value: Number(n),
      unit: { kind: "plain" },
      approximate: false,
      shown: `${n}%`,
      show: { language: "en", as: null, decimals: null, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    },
    ...(claimCheck ? { claimCheck } : {}),
  },
});

const footnoteNode = (id: string, text: string, innerMark?: ClaimCheckAttributes): JSONContent => ({
  type: FOOTNOTE_NODE,
  attrs: { id },
  content: [
    {
      type: "text",
      text,
      ...(innerMark ? { marks: [{ type: CLAIM_CHECK_MARK, attrs: innerMark }] } : {}),
    },
  ],
});

const checkedText = (
  text: string,
  check: ClaimCheckAttributes,
  extraMarks: { type: string }[] = [],
): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: CLAIM_CHECK_MARK, attrs: check }, ...extraMarks],
});

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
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
let columnWidth = 560;

function triggerResize(target: Element): void {
  for (const entry of resizeCallbacks) {
    if (entry.target === target) entry.callback([], {} as ResizeObserver);
  }
}

/**
 * Deterministic inline layout across ProseMirror blocks and text nodes:
 * maps every Text node + character offset and every inline atom element to a real (left, right,
 * top, bottom) box, wrapping across lines at `LINE_W`.
 */
function buildLayout(ed: Editor) {
  const charBoxes = new Map<Text, Box[]>();
  const elemBoxes = new Map<Element, Box>();
  const blockBoxes = new Map<Element, Box>();
  let y = 20;

  const layoutInline = (dom: HTMLElement, maxW: number, startX: number): { endY: number } => {
    let x = startX;
    let lineY = y;
    const walk = (node: Node) => {
      if (node.nodeType === 3) {
        const text = node as Text;
        const len = text.textContent?.length ?? 0;
        const list: Box[] = [];
        for (let i = 0; i < len; i++) {
          if (x + CHAR_W > startX + maxW && x > startX) {
            x = startX;
            lineY += LINE_H;
          }
          list.push({ left: x, right: x + CHAR_W, top: lineY, bottom: lineY + LINE_H });
          x += CHAR_W;
        }
        charBoxes.set(text, list);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as HTMLElement;
      const isAtom =
        el.hasAttribute("data-citation") ||
        el.classList.contains("citation") ||
        el.getAttribute("data-type") === CALCULATED_FIGURE_NODE ||
        el.classList.contains("footnote") ||
        el.hasAttribute("data-footnote-id");
      if (isAtom) {
        if (x + ATOM_W > startX + maxW && x > startX) {
          x = startX;
          lineY += LINE_H;
        }
        elemBoxes.set(el, { left: x, right: x + ATOM_W, top: lineY, bottom: lineY + LINE_H });
        x += ATOM_W;
        return;
      }
      for (const child of el.childNodes) walk(child);
    };
    walk(dom);
    return { endY: lineY + LINE_H };
  };

  const dom = ed.view.dom;
  for (const child of dom.children) {
    const el = child as HTMLElement;
    const top = y;
    const tableEl =
      el.tagName === "TABLE"
        ? el
        : el.classList.contains("tableWrapper")
          ? el.querySelector("table")
          : null;
    if (tableEl) {
      for (const row of tableEl.querySelectorAll("tr")) {
        const rowTop = y;
        let rowBottom = rowTop + LINE_H;
        let cellX = 20;
        for (const cell of row.querySelectorAll("td, th")) {
          const cellEl = cell as HTMLElement;
          let cellY = rowTop;
          for (const p of cellEl.children) {
            y = cellY;
            const res = layoutInline(p as HTMLElement, 160, cellX);
            blockBoxes.set(p, { left: cellX, right: cellX + 160, top: cellY, bottom: res.endY });
            cellY = res.endY;
          }
          blockBoxes.set(cellEl, { left: cellX, right: cellX + 160, top: rowTop, bottom: cellY });
          rowBottom = Math.max(rowBottom, cellY);
          cellX += 170;
        }
        blockBoxes.set(row, { left: 20, right: cellX, top: rowTop, bottom: rowBottom });
        y = rowBottom + 4;
      }
      blockBoxes.set(tableEl, { left: 20, right: 380, top, bottom: y });
      blockBoxes.set(el, { left: 20, right: 380, top, bottom: y });
      y += BLOCK_GAP;
    } else {
      const res = layoutInline(el, LINE_W, 20);
      blockBoxes.set(el, { left: 20, right: 20 + LINE_W, top, bottom: res.endY });
      y = res.endY + BLOCK_GAP;
    }
  }

  const totalH = y + 20;

  const boxOf = (el: Element): DOMRect => {
    if (el === dom) return makeDomRect(0, 0, columnWidth - 40, totalH);
    const direct = elemBoxes.get(el) ?? blockBoxes.get(el);
    if (direct)
      return makeDomRect(
        direct.left,
        direct.top,
        direct.right - direct.left,
        direct.bottom - direct.top,
      );
    // Span or inline element: bounding box of first/last character inside it.
    let minL = Number.POSITIVE_INFINITY;
    let maxR = Number.NEGATIVE_INFINITY;
    let minT = Number.POSITIVE_INFINITY;
    let maxB = Number.NEGATIVE_INFINITY;
    const visit = (n: Node) => {
      if (n.nodeType === 3) {
        const list = charBoxes.get(n as Text);
        if (list) {
          for (const b of list) {
            minL = Math.min(minL, b.left);
            maxR = Math.max(maxR, b.right);
            minT = Math.min(minT, b.top);
            maxB = Math.max(maxB, b.bottom);
          }
        }
      } else if (n.nodeType === 1) {
        const eb = elemBoxes.get(n as Element);
        if (eb) {
          minL = Math.min(minL, eb.left);
          maxR = Math.max(maxR, eb.right);
          minT = Math.min(minT, eb.top);
          maxB = Math.max(maxB, eb.bottom);
        } else {
          for (const c of n.childNodes) visit(c);
        }
      }
    };
    visit(el);
    return Number.isFinite(minL)
      ? makeDomRect(minL, minT, maxR - minL, maxB - minT)
      : makeDomRect(0, 0, 0, 0);
  };

  const clientRectsOf = (el: Element): DOMRect[] => {
    const r = boxOf(el);
    return r.width > 0 && r.height > 0 ? [r] : [];
  };

  const patchEl = (el: Element) => {
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => boxOf(el),
    });
    Object.defineProperty(el, "getClientRects", {
      configurable: true,
      value: () => clientRectsOf(el),
    });
  };
  patchEl(dom);
  for (const el of dom.querySelectorAll("*")) patchEl(el);

  Object.defineProperty(document, "createRange", {
    configurable: true,
    value: () => {
      let startNode: Node | null = null;
      let startOff = 0;
      let endNode: Node | null = null;
      let endOff = 0;
      return {
        setStart: (n: Node, o: number) => {
          startNode = n;
          startOff = o;
        },
        setEnd: (n: Node, o: number) => {
          endNode = n;
          endOff = o;
        },
        getClientRects: () => {
          if (startNode && startNode.nodeType === 3) {
            const list = charBoxes.get(startNode as Text);
            if (!list || list.length === 0) return [];
            const from = Math.max(0, Math.min(startOff, list.length - 1));
            const to =
              endNode === startNode
                ? Math.max(from + 1, Math.min(endOff, list.length))
                : list.length;
            const byLine = new Map<number, Box>();
            for (let i = from; i < to; i++) {
              const b = list[i];
              if (!b) continue;
              const cur = byLine.get(b.top);
              if (cur) {
                cur.left = Math.min(cur.left, b.left);
                cur.right = Math.max(cur.right, b.right);
              } else {
                byLine.set(b.top, { ...b });
              }
            }
            return [...byLine.values()].map((b) =>
              makeDomRect(b.left, b.top, b.right - b.left, b.bottom - b.top),
            );
          }
          if (startNode && startNode.nodeType === 1) {
            const child = startNode.childNodes[startOff];
            if (child && child.nodeType === 1) {
              const r = boxOf(child as Element);
              return r.width > 0 ? [r] : [];
            }
          }
          return [];
        },
        getBoundingClientRect: () => makeDomRect(0, 0, 0, 0),
      };
    },
  });

  ed.view.coordsAtPos = (pos: number, side = 1) => {
    const resolved = ed.view.domAtPos(pos);
    if (resolved.node.nodeType === 3) {
      const list = charBoxes.get(resolved.node as Text);
      if (list && list.length > 0) {
        const idx =
          side < 0
            ? Math.max(0, Math.min(resolved.offset - 1, list.length - 1))
            : Math.max(0, Math.min(resolved.offset, list.length - 1));
        const b = list[idx];
        if (b) {
          const x = side < 0 ? b.right : b.left;
          return { left: x, right: x, top: b.top, bottom: b.bottom };
        }
      }
    }
    const target =
      resolved.node.nodeType === 1
        ? (resolved.node.childNodes[Math.max(0, resolved.offset + (side < 0 ? -1 : 0))] as
            | Element
            | undefined)
        : undefined;
    if (target && target.nodeType === 1) {
      const r = boxOf(target);
      const x = side < 0 ? r.right : r.left;
      return { left: x, right: x, top: r.top, bottom: r.bottom };
    }
    return { left: 20, right: 20, top: 20, bottom: 20 + LINE_H };
  };

  return { boxOf, totalH };
}

function flushRafs(): void {
  const batch = rafQueue;
  rafQueue = [];
  for (const entry of batch) entry.cb(performance.now());
}

function readPlaced(
  host: HTMLElement,
): Map<string, { left: number; top: number; inline: boolean }> {
  const layer = host.querySelector<HTMLElement>('[data-testid="margin-checks"]');
  const out = new Map<string, { left: number; top: number; inline: boolean }>();
  if (!layer) return out;
  for (const child of layer.children) {
    if (!(child instanceof HTMLButtonElement) || !child.dataset.markKey) continue;
    const match = child.style.translate.match(/(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px/);
    if (!match) continue;
    out.set(child.dataset.markKey, {
      left: Number(match[1]),
      top: Number(match[2]),
      inline: child.classList.contains("claim-mark--inline"),
    });
  }
  return out;
}

beforeEach(() => {
  vi.useFakeTimers();
  resizeCallbacks = [];
  rafQueue = [];
  nextRafId = 1;
  columnWidth = 560;

  const doc = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(doc, "styleSheets", { value: [] });
  Object.defineProperty(doc, "fonts", {
    value: {
      status: "loaded",
      addEventListener: () => {},
      removeEventListener: () => {},
      ready: Promise.resolve(),
    },
  });
  Object.defineProperty(doc, "getSelection", {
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
  doc.documentElement.dataset.motion = "off";
  const win = doc.defaultView;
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
  Object.assign(win, {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    reportError: () => undefined,
  });
  win.HTMLElement.prototype.showPopover = function showPopover() {
    this.setAttribute("data-popover-open", "true");
  };
  win.HTMLElement.prototype.hidePopover = function hidePopover() {
    this.removeAttribute("data-popover-open");
  };
  win.HTMLElement.prototype.checkVisibility = () => true;
  if (typeof win.HTMLElement.prototype.getClientRects !== "function") {
    Object.defineProperty(win.HTMLElement.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
  const rawMatches = win.HTMLElement.prototype.matches;
  Object.defineProperty(win.HTMLElement.prototype, "matches", {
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

  for (const [name, value] of Object.entries({
    document: doc,
    window: win,
    HTMLElement: win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Element: win.Element,
    Event: win.Event,
    FocusEvent: win.Event,
    Node: win.Node,
    MutationObserver: win.MutationObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue = rafQueue.filter((e) => e.id !== id);
    },
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
      paddingRight: "0px",
      getPropertyValue: () => "8px",
    }),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(name, value);
  }

  container = doc.createElement("div", {});
  container.className = "mind-column";
  doc.body.append(container);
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

function buildEightCaseDoc(): JSONContent {
  const cMidCite = makeCheck("case-1-mid-cite", "The river rose in winter.");
  const cTwoCite = makeCheck("case-2-two-cites", "Ships called at berth one and berth two.");
  const cCiteBeforeStop = makeCheck("case-3a-cite-before-stop", "Tides peaked in March.");
  const cCiteAtEnd = makeCheck("case-3b-cite-at-end", "Tides peaked in April");
  const cFootnoteMid = makeCheck("case-4a-footnote-mid", "Depths were measured at noon.");
  const cFootnoteEnd = makeCheck("case-4b-footnote-end", "Depths held steady");
  const cFootnoteInside = checkForFootnote(
    makeCheck("case-4c-footnote-inner", "Measured by lead line."),
  );
  const cFigureMid = makeCheck("case-5a-figure-mid", "Growth hit 18% this quarter.");
  const cFigureEnd = makeCheck("case-5b-figure-end", "Growth hit 24%");
  const cBoldMid = makeCheck("case-6-bold-mid", "The western quay opened on Monday.");
  const cThreeLines = makeCheck(
    "case-7-three-lines",
    "The harbour master logged every vessel arriving through the eastern channel across the entire winter season without missing a single morning tide.",
  );
  const cTableCell = makeCheck("case-8-table-cell", "Berth four handled cargo on Tuesday.");
  const cSplit = makeCheck("case-9-split", "First half after Enter. Second half after Enter.");
  const cSplitExcluded = makeCheck("case-10-split-excluded", "First half kept after Enter.");

  return {
    type: "doc",
    content: [
      // 1. Citation in the middle
      {
        type: "paragraph",
        attrs: { blockId: "b-1" },
        content: [
          checkedText("The river rose ", cMidCite),
          citationNode("River rose"),
          checkedText(" in winter.", cMidCite),
        ],
      },
      // 2. Two Citations
      {
        type: "paragraph",
        attrs: { blockId: "b-2" },
        content: [
          checkedText("Ships called at ", cTwoCite),
          citationNode("Berth one"),
          checkedText(" berth one and ", cTwoCite),
          citationNode("Berth two"),
          checkedText(" berth two.", cTwoCite),
        ],
      },
      // 3a. Citation last before the full stop
      {
        type: "paragraph",
        attrs: { blockId: "b-3a" },
        content: [
          checkedText("Tides peaked in March", cCiteBeforeStop),
          citationNode("March tides"),
          checkedText(".", cCiteBeforeStop),
        ],
      },
      // 3b. Citation at the very end
      {
        type: "paragraph",
        attrs: { blockId: "b-3b" },
        content: [checkedText("Tides peaked in April ", cCiteAtEnd), citationNode("April tides")],
      },
      // 4a. Footnote in the middle (with its own inner check 4c)
      {
        type: "paragraph",
        attrs: { blockId: "b-4a" },
        content: [
          checkedText("Depths were measured", cFootnoteMid),
          footnoteNode("fn-1", "Measured by lead line.", cFootnoteInside),
          checkedText(" at noon.", cFootnoteMid),
        ],
      },
      // 4b. Footnote at the very end
      {
        type: "paragraph",
        attrs: { blockId: "b-4b" },
        content: [
          checkedText("Depths held steady", cFootnoteEnd),
          footnoteNode("fn-2", "No change."),
        ],
      },
      // 5a. Number chip in the middle
      {
        type: "paragraph",
        attrs: { blockId: "b-5a" },
        content: [
          checkedText("Growth hit ", cFigureMid),
          figureNode("18"),
          checkedText(" this quarter.", cFigureMid),
        ],
      },
      // 5b. Number chip at the very end
      {
        type: "paragraph",
        attrs: { blockId: "b-5b" },
        content: [checkedText("Growth hit ", cFigureEnd), figureNode("24")],
      },
      // 6. Bold in the middle
      {
        type: "paragraph",
        attrs: { blockId: "b-6" },
        content: [
          checkedText("The ", cBoldMid),
          checkedText("western quay", cBoldMid, [{ type: "bold" }]),
          checkedText(" opened on Monday.", cBoldMid),
        ],
      },
      // 7. Sentence over three lines (with bold in line 1 so spans are split across lines)
      {
        type: "paragraph",
        attrs: { blockId: "b-7" },
        content: [
          checkedText("The ", cThreeLines),
          checkedText("harbour master", cThreeLines, [{ type: "bold" }]),
          checkedText(
            " logged every vessel arriving through the eastern channel across the entire winter season without missing a single morning tide.",
            cThreeLines,
          ),
        ],
      },
      // 8. Sentence in a table cell (with Citation + bold)
      {
        type: "table",
        attrs: { blockId: "b-8" },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [
                  {
                    type: "paragraph",
                    attrs: { blockId: "b-8-cell" },
                    content: [
                      checkedText("Berth ", cTableCell),
                      citationNode("Berth four"),
                      checkedText(" four ", cTableCell, [{ type: "bold" }]),
                      checkedText("handled cargo on Tuesday.", cTableCell),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      // 9. Same check split across two sentences by Enter
      {
        type: "paragraph",
        attrs: { blockId: "b-9a" },
        content: [checkedText("First half after Enter.", cSplit)],
      },
      {
        type: "paragraph",
        attrs: { blockId: "b-9b" },
        content: [checkedText("Second half after Enter.", cSplit)],
      },
      // 10. Check split by Enter where the later Block only names its cited Document (excluded from shownClaims)
      {
        type: "paragraph",
        attrs: { blockId: "b-10a" },
        content: [checkedText("First half kept after Enter.", cSplitExcluded)],
      },
      {
        type: "paragraph",
        attrs: { blockId: "b-10b" },
        content: [checkedText("Harbour report", cSplitExcluded), citationNode("Harbour report")],
      },
    ],
  };
}

async function mountMarginChecks(foldedWidth: number) {
  columnWidth = foldedWidth;
  const marginPath = "../../src/renderer/src/editor/MarginChecks.tsx";
  const { MarginChecks } = (await import(marginPath)) as {
    MarginChecks: ComponentType<{ editor: Editor; mind: { id: string; doc: Y.Doc } }>;
  };
  const { shownClaims, markKeyOf } = await import("../../src/renderer/src/editor/claimChecks");
  const { MindIdContext } = await import("../../src/renderer/src/editor/mindContext");

  const editorHost = document.createElement("div");
  container.append(editorHost);
  const ed = new Editor({
    element: editorHost,
    injectCSS: false,
    extensions: [...noteExtensions(), ClaimChecks, CitationNumbers],
    content: buildEightCaseDoc(),
  });
  editor = ed;

  const { totalH } = buildLayout(ed);
  Object.defineProperty(container, "getBoundingClientRect", {
    configurable: true,
    value: () => makeDomRect(0, 0, columnWidth, totalH),
  });
  Object.defineProperty(container, "clientWidth", {
    configurable: true,
    get: () => columnWidth,
  });

  const ydoc = new Y.Doc();
  const marginHost = document.createElement("div");
  container.append(marginHost);
  const marginRoot = createRoot(marginHost);
  await act(() => {
    marginRoot.render(
      createElement(
        MindIdContext.Provider,
        { value: MIND_ID },
        createElement(MarginChecks, { editor: ed, mind: { id: MIND_ID, doc: ydoc } }),
      ),
    );
  });
  const layer = marginHost.querySelector<HTMLElement>('[data-testid="margin-checks"]');
  if (layer) {
    Object.defineProperty(layer, "getBoundingClientRect", {
      configurable: true,
      value: () => makeDomRect(0, 0, columnWidth, totalH),
    });
  }
  await act(() => {
    triggerResize(container);
    triggerResize(ed.view.dom);
    buildLayout(ed);
    flushRafs();
    vi.advanceTimersByTime(200);
    buildLayout(ed);
    flushRafs();
  });

  return { ed, marginHost, marginRoot, shownClaims, markKeyOf };
}

describe("folded-margin check mark placement across all 8 inline cases", () => {
  // protects=every folded mark sits at its sentence's end (matching endOfSentence), past mid-sentence Citations, two Citations, Citations before full stop or at end, footnotes, CalculatedFigure chips, bold text, 3-line wrapping, table cells, and Enter-split duplicate ids, in both full-measure (!keepBoxes) and edited-block (keepBoxes) passes; fails_when=spansById keeps the first [data-claim-check] span or measures preceding text when the sentence ends in an inline atom
  test("whole-Note folded pass (!keepBoxes) and edited-block pass (keepBoxes) match endOfSentence for all 8 cases", async () => {
    const { ed, marginHost, marginRoot, shownClaims, markKeyOf } = await mountMarginChecks(560);
    try {
      const verifyAll = (phase: string) => {
        const claims = shownClaims(ed.state);
        expect(claims.length).toBeGreaterThan(8);
        const placed = readPlaced(marginHost);
        for (const claim of claims) {
          const key = markKeyOf(ed.state, claim);
          const got = placed.get(key);
          const expected = endOfSentence(ed, claim.sentence.to);
          expect(expected, `${phase}: endOfSentence for ${key}`).not.toBeNull();
          expect(got, `${phase}: placed mark for ${key}`).toBeDefined();
          if (!got || !expected) continue;
          const expectedLeft = Math.round(expected.at + INLINE_GAP);
          const expectedTop = Math.round((expected.top + expected.bottom) / 2 - MARK_HEIGHT / 2);
          expect(got.inline, `${phase}: inline flag for ${key}`).toBe(true);
          expect(got.left, `${phase}: inlineLeft for ${key}`).toBe(expectedLeft);
          expect(got.top, `${phase}: top for ${key}`).toBe(expectedTop);
        }
      };

      // 1. Full pass (!keepBoxes with > 8 claims)
      const initialClaims = shownClaims(ed.state);
      expect(
        initialClaims.some((c) => c.check.id === "case-4c-footnote-inner"),
        "inner footnote check must be present in shownClaims",
      ).toBe(true);
      expect(
        initialClaims.filter((c) => c.check.id === "case-10-split-excluded").length,
        "later source-name-only Block must be excluded from shownClaims",
      ).toBe(1);
      verifyAll("full-measure");

      // 2. Verify case-7 truly wrapped onto 3 lines (endOfSentence.top is 2 line heights below start)
      const threeLineClaim = shownClaims(ed.state).find((c) => c.check.id === "case-7-three-lines");
      expect(threeLineClaim).toBeDefined();
      if (threeLineClaim) {
        const start = startOfSentence(ed, threeLineClaim.sentence.from, threeLineClaim.sentence.to);
        const end = endOfSentence(ed, threeLineClaim.sentence.to);
        expect(start && end ? end.top - start.top : 0).toBeGreaterThanOrEqual(2 * LINE_H);
      }

      // 3. In-place edit on a paragraph with a mid-sentence Citation AND in a table cell (keepBoxes)
      for (const targetId of ["case-1-mid-cite", "case-6-bold-mid", "case-8-table-cell"]) {
        const target = shownClaims(ed.state).find((c) => c.check.id === targetId);
        expect(target, `find ${targetId}`).toBeDefined();
        if (!target) continue;
        // Touch the text inside that block without changing its height (exercises keepBoxes + spansById)
        ed.view.dispatch(ed.state.tr.insertText("x", target.sentence.from + 1));
        buildLayout(ed);
        await act(() => {
          flushRafs();
          flushRafs();
        });
        verifyAll(`after-edit-${targetId}`);
      }

      // 4. readClaimLiveBox falls back to endOfSentence when sentence ends in an inline atom
      for (const atomId of ["case-3b-cite-at-end", "case-4b-footnote-end", "case-5b-figure-end"]) {
        const claim = shownClaims(ed.state).find((c) => c.check.id === atomId);
        expect(claim, `find ${atomId}`).toBeDefined();
        if (!claim) continue;
        const firstSpan = ed.view.dom.querySelector<HTMLElement>(`[data-claim-check="${atomId}"]`);
        const live = readClaimLiveBox(ed, true, INLINE_GAP, { top: 0, left: 0 }, claim, firstSpan);
        const expected = endOfSentence(ed, claim.sentence.to);
        expect(live && expected).toBeTruthy();
        if (live && expected) {
          expect(live.box.at, `readClaimLiveBox for ${atomId}`).toBe(
            Math.round(expected.at + INLINE_GAP),
          );
        }
      }
    } finally {
      await act(() => marginRoot.unmount());
    }
  });

  // protects=unfolded margin marks stay on each sentence's first line in the right margin; fails_when=folded last-span selection leaks into unfolded mode
  test("unfolded mode still places marks on each sentence's first line", async () => {
    const { ed, marginHost, marginRoot, shownClaims, markKeyOf } = await mountMarginChecks(900);
    try {
      const claims = shownClaims(ed.state);
      const placed = readPlaced(marginHost);
      const threeLine = claims.find((c) => c.check.id === "case-7-three-lines");
      expect(threeLine).toBeDefined();
      if (threeLine) {
        const key = markKeyOf(ed.state, threeLine);
        const got = placed.get(key);
        const firstLine = startOfSentence(ed, threeLine.sentence.from, threeLine.sentence.to);
        expect(got && firstLine).toBeTruthy();
        if (got && firstLine) {
          expect(got.inline).toBe(false);
          expect(got.top).toBe(
            Math.round((firstLine.top + firstLine.bottom) / 2 - MARK_HEIGHT / 2),
          );
        }
      }
    } finally {
      await act(() => marginRoot.unmount());
    }
  });
});
