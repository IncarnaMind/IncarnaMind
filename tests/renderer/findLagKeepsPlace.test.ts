import { DOMParser } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";
import type { Sheet } from "../../src/core/documents/formats/grid";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import type { WorkedCellMap } from "../../src/core/documents/formats/xlsxChartSource";
import type { ViewerTarget } from "../../src/renderer/src/store";
import type { SheetMatch } from "../../src/renderer/src/viewer/sheetMatches";

const deferred = vi.hoisted(() => ({ hold: false, kept: "" }));

const pdfState = vi.hoisted(() => {
  return {
    pages: [
      "MASTER SERVICES AGREEMENT",
      "9.1 Terminate this Agreement for convenience.",
      "9.2 Terminate this Agreement immediately.",
    ],
    holdSearch: false,
    releaseSearch: [] as (() => void)[],
  };
});

// React checks `"oninput" in document` once when `react-dom/client` loads (#2302).
const bootstrapDoc = new DOMParser().parseFromString(
  "<!doctype html><html><body></body></html>",
  "text/html",
);
Object.assign(bootstrapDoc, { oninput: null });
Object.assign(globalThis, {
  document: bootstrapDoc,
  window: bootstrapDoc.defaultView,
  cancelAnimationFrame: () => undefined,
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useDeferredValue: <T>(value: T): T => {
      const live = actual.useDeferredValue(value);
      if (typeof value === "string") {
        if (!deferred.hold) deferred.kept = value;
        return deferred.kept as T;
      }
      return live;
    },
  };
});

vi.mock("../../src/renderer/src/viewer/pdfjs", () => {
  const fakePage = (page: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 400 * scale, height: 600 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    getTextContent: async () => ({
      items: [{ str: pdfState.pages[page - 1] ?? "", hasEOL: true }],
    }),
    getAnnotations: async () => [],
    cleanup: () => undefined,
  });
  const fakePdf = {
    get numPages() {
      return pdfState.pages.length;
    },
    getPage: async (page: number) => fakePage(page),
    getOutline: async () => null,
    getSignatures: async () => {
      if (pdfState.holdSearch) {
        await new Promise<void>((resolve) => pdfState.releaseSearch.push(resolve));
      }
      return [];
    },
  };
  const fakePdfJs = {
    RenderingCancelledException: class extends Error {},
    TextLayer: class {
      textDivs: HTMLElement[] = [];
      textContentItemsStr: string[] = [];
      async render() {}
      cancel() {}
    },
    getDocument: () => ({ promise: Promise.resolve(fakePdf), destroy: async () => undefined }),
  };
  return {
    loadPdfJs: async () => fakePdfJs,
    openPdf: () => ({ promise: Promise.resolve(fakePdf), destroy: () => Promise.resolve() }),
    isMissingDocumentError: () => false,
    isPasswordError: () => false,
  };
});

const { act, createElement, useRef } = await import("react");
const { mountViewerDom } = await import("../helpers/viewerDom");

interface TrackedRange {
  startContainer: Node | null;
  startOffset: number;
  endContainer: Node | null;
  endOffset: number;
  setStart(node: Node, offset: number): void;
  setEnd(node: Node, offset: number): void;
  getBoundingClientRect(): DOMRect;
  text(): string;
}

const rangeTopFor = (node: Node | null): number => {
  const el = node?.parentElement?.closest<HTMLElement>("[data-top]");
  return el ? Number(el.dataset.top) : 100;
};

function makeRange(): TrackedRange {
  const range: TrackedRange = {
    startContainer: null,
    startOffset: 0,
    endContainer: null,
    endOffset: 0,
    setStart(node, offset) {
      range.startContainer = node;
      range.startOffset = offset;
    },
    setEnd(node, offset) {
      range.endContainer = node;
      range.endOffset = offset;
    },
    getBoundingClientRect: () => {
      const top = rangeTopFor(range.startContainer);
      return { top, bottom: top + 20, left: 0, right: 40, width: 40, height: 20 } as DOMRect;
    },
    text() {
      if (!range.startContainer || range.startContainer !== range.endContainer) return "";
      return (range.startContainer.textContent ?? "").slice(range.startOffset, range.endOffset);
    },
  };
  return range;
}

const TAB_ID = "tab-lag";
let mounted: ReturnType<typeof mountViewerDom> | null = null;
let highlights = new Map<string, Set<TrackedRange>>();

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  highlights = new Map();
  deferred.hold = false;
  deferred.kept = "";
  pdfState.holdSearch = false;
  pdfState.releaseSearch = [];
});

async function setupDom(answers: Record<string, unknown> = {}, doc?: Document) {
  highlights = new Map();
  mounted = mountViewerDom(() => ({ status: 200, bytes: new TextEncoder().encode("%PDF-1.4\n") }), {
    listVersions: () => Promise.resolve([]),
    readScannedText: () => Promise.resolve({ pages: [] }),
    ...answers,
  });
  const dom = mounted.container.ownerDocument;
  const win = dom.defaultView;
  if (!win) throw new Error("No window.");
  Object.assign(dom, { oninput: null });
  Object.defineProperty(dom, "styleSheets", { value: [] });
  Object.defineProperty(dom, "createRange", { value: makeRange, configurable: true });
  Object.assign(win.Element.prototype, {
    scrollIntoView: () => undefined,
    select: () => undefined,
    getBoundingClientRect(this: HTMLElement) {
      const top = Number(this.dataset?.rectTop ?? 0);
      const bottom = Number(this.dataset?.rectBottom ?? 600);
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        right: 800,
        bottom,
        width: 800,
        height: bottom - top,
      } as DOMRect;
    },
  });
  vi.stubGlobal("CSS", { escape: (text: string) => text, highlights });
  vi.stubGlobal("Highlight", Set);
  vi.stubGlobal("HTMLDetailsElement", win.HTMLElement);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("getComputedStyle", () => ({
    fontStyle: "",
    fontWeight: "",
    fontSize: "",
    fontFamily: "",
  }));

  const { useAppStore } = await import("../../src/renderer/src/store");
  const { useMeetings } = await import("../../src/renderer/src/meetings");
  const { useConversations } = await import("../../src/renderer/src/conversations");
  await act(() => {
    useConversations.setState({ list: [], openId: null } as never);
    useAppStore.setState({
      status: { kind: "ready" },
      documents: doc ? [doc] : [],
      library: null,
      minds: [],
      keptCitationTexts: [],
      settings: { language: "en", device: {}, user: { personId: null } } as never,
    } as never);
    useMeetings.setState({ meetings: [] });
  });
  return mounted;
}

const settled = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn++) await Promise.resolve();
  });

function setInput(container: HTMLElement, testId: string, value: string): Promise<void> {
  const field = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  if (!field) throw new Error(`Missing [data-testid="${testId}"].`);
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  return act(async () => {
    if (setter) setter.call(field, value);
    else field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter(container: HTMLElement, testId: string, shiftKey = false): Promise<void> {
  const field = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  if (!field) throw new Error(`Missing [data-testid="${testId}"].`);
  return act(async () => {
    const event = new Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(event, { key: "Enter", shiftKey, isComposing: false });
    field.dispatchEvent(event);
  });
}

function clickTestId(container: HTMLElement, testId: string): Promise<void> {
  const el = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!el) throw new Error(`Missing [data-testid="${testId}"].`);
  return act(async () => {
    el.dispatchEvent(new Event("click", { bubbles: true }));
  });
}

const textOf = (container: HTMLElement, testId: string) =>
  container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null;

const currentHighlightText = () =>
  [...(highlights.get("viewer-find-current")?.values() ?? [])]
    .map((range) => range.text())
    .join("");

describe("Find keeps steps pressed before a lagging search catches up (#1464)", () => {
  test("useDomFind holds steps while deferred query lags and applies them after first-in-view", async () => {
    const view = await setupDom();
    const { useDomFind } = await import("../../src/renderer/src/viewer/useDomFind");
    const { viewerHandleInUse, ViewerTabContext } = await import(
      "../../src/renderer/src/commands/handles"
    );

    function Viewer({ tops }: { tops: readonly [number, number, number] }) {
      const find = useDomFind({ tabId: TAB_ID });
      return createElement(
        "div",
        null,
        find.bar,
        createElement(
          "div",
          { ref: find.scroller, "data-rect-top": "0", "data-rect-bottom": "600" },
          createElement(
            "div",
            { ref: find.root },
            createElement("p", { "data-top": String(tops[0]) }, "MASTER SERVICES AGREEMENT"),
            createElement(
              "p",
              { "data-top": String(tops[1]) },
              "9.1 Terminate this Agreement for convenience.",
            ),
            createElement(
              "p",
              { "data-top": String(tops[2]) },
              "9.2 Terminate this Agreement immediately.",
            ),
          ),
        ),
      );
    }

    let renderTick = 0;
    const render = (tops: readonly [number, number, number] = [100, 200, 300]) => {
      renderTick++;
      return act(() =>
        view.root.render(
          createElement(
            ViewerTabContext.Provider,
            { value: TAB_ID },
            createElement(Viewer, { tops, ...({ "data-tick": renderTick } as object) }),
          ),
        ),
      );
    };

    await render([100, 200, 300]);
    await act(() => viewerHandleInUse("find", null)?.open());

    // Catch up on "agree" first (3 matches, same count as "agreement").
    await setInput(view.container, "viewer-find-field", "agree");
    expect(textOf(view.container, "viewer-find-count")).toBe("1 of 3");

    // Now lag useDeferredValue while finishing "agreement", and press Enter before it catches up.
    deferred.hold = true;
    await setInput(view.container, "viewer-find-field", "agreement");
    expect(textOf(view.container, "viewer-find-count")).toBe("");
    await pressEnter(view.container, "viewer-find-field", false);
    expect(textOf(view.container, "viewer-find-count")).toBe("");

    // An intermediate deferred value ("agreem") must neither show a stale count nor consume the step.
    deferred.kept = "agreem";
    await render([100, 200, 300]);
    expect(textOf(view.container, "viewer-find-count")).toBe("");

    // Search catches up to "agreement": lands on first-in-view (0) + 1 = 2 of 3.
    deferred.hold = false;
    await render([100, 200, 300]);
    expect(textOf(view.container, "viewer-find-count")).toBe("2 of 3");
    expect(currentHighlightText()).toBe("Agreement");

    // Shift+Enter steps back to 1 of 3 (not 3 of 3).
    await pressEnter(view.container, "viewer-find-field", true);
    expect(textOf(view.container, "viewer-find-count")).toBe("1 of 3");

    // With match 0 scrolled above view (first-in-view = 1), a held Enter lands on 3 of 3.
    await setInput(view.container, "viewer-find-field", "");
    deferred.hold = true;
    await render([-100, 200, 300]);
    await setInput(view.container, "viewer-find-field", "agreement");
    // Arrow button stays enabled while searching from empty and queues its step too.
    const nextButton = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="viewer-find-next"]',
    );
    expect(nextButton?.disabled).toBe(false);
    await clickTestId(view.container, "viewer-find-next");
    deferred.hold = false;
    await render([-100, 200, 300]);
    expect(textOf(view.container, "viewer-find-count")).toBe("3 of 3");

    // Typing again before catch-up discards steps queued for the earlier query.
    await setInput(view.container, "viewer-find-field", "");
    deferred.hold = true;
    await setInput(view.container, "viewer-find-field", "agree");
    await pressEnter(view.container, "viewer-find-field", false);
    await setInput(view.container, "viewer-find-field", "agreement");
    deferred.hold = false;
    await render([-100, 200, 300]);
    expect(textOf(view.container, "viewer-find-count")).toBe("2 of 3");
  });

  test("useSheetFind holds steps while deferred query lags and never mixes place and total across queries", async () => {
    const view = await setupDom();
    const { useSheetFind } = await import("../../src/renderer/src/viewer/sheetFind");
    const { viewerHandleInUse, ViewerTabContext } = await import(
      "../../src/renderer/src/commands/handles"
    );

    const sheets: Sheet[] = [
      {
        name: "Summary",
        cells: [
          { row: 1, column: 0, value: "MASTER SERVICES AGREEMENT", numeric: false },
          { row: 5, column: 0, value: "9.1 Terminate this Agreement", numeric: false },
          { row: 10, column: 0, value: "9.2 Terminate this Agreement", numeric: false },
          { row: 20, column: 0, value: "Only match here", numeric: false },
        ],
        merges: [],
        rowCount: 20,
        columnCount: 1,
        columnWidths: [],
      },
    ];
    const shown: SheetMatch[] = [];
    const seenCounts: string[] = [];

    function SheetHarness({ topRow }: { topRow: number }) {
      const box = useRef<HTMLDivElement>(null);
      const find = useSheetFind({
        sheets,
        active: 0,
        box,
        show: (match) => shown.push(match),
      });
      return createElement(
        "div",
        { ref: box },
        find.bar,
        createElement(
          "div",
          { "data-testid": "viewer-grid", "data-rect-top": "0", "data-rect-bottom": "600" },
          createElement(
            "table",
            null,
            createElement(
              "tbody",
              null,
              createElement(
                "tr",
                null,
                createElement("th", {
                  "data-row-header": String(topRow),
                  "data-rect-top": "40",
                  "data-rect-bottom": "60",
                }),
                createElement("td", { "data-ref": `A${topRow}` }, "Agreement"),
              ),
            ),
          ),
        ),
      );
    }

    let tick = 0;
    const render = (topRow = 1) => {
      tick++;
      return act(() =>
        view.root.render(
          createElement(
            ViewerTabContext.Provider,
            { value: TAB_ID },
            createElement(SheetHarness, { topRow, ...({ "data-tick": tick } as object) }),
          ),
        ),
      );
    };

    await render(1);
    await act(() => viewerHandleInUse("find", null)?.open());

    await setInput(view.container, "viewer-find-field", "agree");
    expect(textOf(view.container, "viewer-find-count")).toBe("1 of 3");
    shown.length = 0;

    // Lag deferred query while typing "agreement" and press Enter before catch-up.
    deferred.hold = true;
    await setInput(view.container, "viewer-find-field", "agreement");
    expect(textOf(view.container, "viewer-find-count")).toBe("");
    await pressEnter(view.container, "viewer-find-field", false);
    expect(textOf(view.container, "viewer-find-count")).toBe("");
    expect(shown).toEqual([]);

    // Intermediate deferred prefix does not drop the held step or navigate early.
    deferred.kept = "agreem";
    await render(1);
    expect(textOf(view.container, "viewer-find-count")).toBe("");
    expect(shown).toEqual([]);

    // Catch up to "agreement": lands on row 5 (2 of 3), then Shift+Enter goes back to row 1 (1 of 3).
    deferred.hold = false;
    await render(1);
    expect(textOf(view.container, "viewer-find-count")).toBe("2 of 3");
    expect(shown.at(-1)).toEqual({ sheet: 0, row: 5, column: 0, nth: 0 });

    await pressEnter(view.container, "viewer-find-field", true);
    expect(textOf(view.container, "viewer-find-count")).toBe("1 of 3");
    expect(shown.at(-1)).toEqual({ sheet: 0, row: 1, column: 0, nth: 0 });

    // Starting at top row 5 (first-in-view = index 1), a held arrow click from empty lands on 3 of 3 (row 10).
    await setInput(view.container, "viewer-find-field", "");
    shown.length = 0;
    deferred.hold = true;
    await render(5);
    await setInput(view.container, "viewer-find-field", "agreement");
    await clickTestId(view.container, "viewer-find-next");
    deferred.hold = false;
    await render(5);
    expect(textOf(view.container, "viewer-find-count")).toBe("3 of 3");
    expect(shown.at(-1)).toEqual({ sheet: 0, row: 10, column: 0, nth: 0 });

    // Switching from 3 of 3 ("agreement") to 1-match ("only") never renders "3 of 1".
    deferred.hold = true;
    await setInput(view.container, "viewer-find-field", "only");
    seenCounts.push(textOf(view.container, "viewer-find-count") ?? "");
    deferred.hold = false;
    await render(5);
    seenCounts.push(textOf(view.container, "viewer-find-count") ?? "");
    expect(seenCounts).toEqual(["", "1 of 1"]);
    expect(shown.at(-1)).toEqual({ sheet: 0, row: 20, column: 0, nth: 0 });
  });

  test("useSheetFind keeps the selected cell when worked values arrive and places from the active sheet when the first matches appear", async () => {
    const view = await setupDom();
    const { useSheetFind } = await import("../../src/renderer/src/viewer/sheetFind");
    const { viewerHandleInUse, ViewerTabContext } = await import(
      "../../src/renderer/src/commands/handles"
    );

    const sheet1: Sheet = {
      name: "First",
      cells: [{ row: 100, column: 0, value: "250", numeric: true }],
      merges: [],
      rowCount: 100,
      columnCount: 2,
      columnWidths: [],
      layout: {
        shown: new Map(),
        noValue: new Set([cellIndex(1, 0), cellIndex(2, 0)]),
      } as unknown as Sheet["layout"],
    };
    const sheet2: Sheet = {
      name: "Second",
      cells: [],
      merges: [],
      rowCount: 20,
      columnCount: 2,
      columnWidths: [],
      layout: {
        shown: new Map(),
        noValue: new Set([cellIndex(2, 0), cellIndex(8, 0)]),
      } as unknown as Sheet["layout"],
    };
    const sheets = [sheet1, sheet2];
    const shown: SheetMatch[] = [];

    function SheetHarness({
      active,
      topRow,
      worked,
    }: {
      active: number;
      topRow: number;
      worked: WorkedCellMap | null;
    }) {
      const box = useRef<HTMLDivElement>(null);
      const find = useSheetFind({
        sheets,
        active,
        box,
        worked,
        show: (match) => shown.push(match),
      });
      return createElement(
        "div",
        { ref: box },
        find.bar,
        createElement(
          "div",
          { "data-testid": "viewer-grid", "data-rect-top": "0", "data-rect-bottom": "600" },
          createElement(
            "table",
            null,
            createElement(
              "tbody",
              null,
              createElement(
                "tr",
                null,
                createElement("th", {
                  "data-row-header": String(topRow),
                  "data-rect-top": "40",
                  "data-rect-bottom": "60",
                }),
                createElement("td", { "data-ref": `A${topRow}` }, ""),
              ),
            ),
          ),
        ),
      );
    }

    const render = (active: number, topRow: number, worked: WorkedCellMap | null) =>
      act(() =>
        view.root.render(
          createElement(
            ViewerTabContext.Provider,
            { value: TAB_ID },
            createElement(SheetHarness, { active, topRow, worked }),
          ),
        ),
      );

    // 1. Existing match on A100 stays selected when a new worked match arrives earlier at A1.
    await render(0, 1, null);
    await act(() => viewerHandleInUse("find", null)?.open());
    await setInput(view.container, "viewer-find-field", "250");
    expect(textOf(view.container, "viewer-find-count")).toBe("1 of 1");
    expect(shown).toEqual([{ sheet: 0, row: 100, column: 0, nth: 0 }]);
    shown.length = 0;

    const workedWithEarlier: WorkedCellMap = new Map([
      [
        "First",
        { cells: new Map([[cellIndex(1, 0), "250"]]), numbers: new Map(), notWorked: new Set() },
      ],
    ]);
    await render(0, 1, workedWithEarlier);
    expect(textOf(view.container, "viewer-find-count")).toBe("2 of 2");
    expect(shown).toEqual([]);

    // Next wraps from A100 (2 of 2) to A1 (1 of 2).
    await pressEnter(view.container, "viewer-find-field", false);
    expect(textOf(view.container, "viewer-find-count")).toBe("1 of 2");
    expect(shown).toEqual([{ sheet: 0, row: 1, column: 0, nth: 0 }]);

    // If the currently selected cell disappears, fall back to the nearest index (0 -> A100).
    await render(0, 1, null);
    expect(textOf(view.container, "viewer-find-count")).toBe("1 of 1");

    // 2. When there was no match before and worked matches arrive, place on active sheet from topRow and navigate.
    shown.length = 0;
    await render(1, 5, null);
    await setInput(view.container, "viewer-find-field", "999");
    expect(shown).toEqual([]);

    const workedLater: WorkedCellMap = new Map([
      [
        "First",
        { cells: new Map([[cellIndex(2, 0), "999"]]), numbers: new Map(), notWorked: new Set() },
      ],
      [
        "Second",
        {
          cells: new Map([
            [cellIndex(2, 0), "999"],
            [cellIndex(8, 0), "999"],
          ]),
          numbers: new Map(),
          notWorked: new Set(),
        },
      ],
    ]);
    await render(1, 5, workedLater);
    expect(textOf(view.container, "viewer-find-count")).toBe("3 of 3");
    expect(shown).toEqual([{ sheet: 1, row: 8, column: 0, nth: 0 }]);
  });

  test("PdfView holds steps while async page search is in flight and applies them after first match", async () => {
    const doc = {
      id: "doc-pdf",
      name: "Contract.pdf",
      title: "Contract.pdf",
      path: "/tmp/Contract.pdf",
      kind: "pdf",
      status: "ready",
      contentHash: "hash-pdf",
      failure: null,
      speakers: null,
      tags: [],
      web: null,
    } as unknown as Document;

    const view = await setupDom(
      {
        listVersions: () => Promise.resolve([]),
        readScannedText: () => Promise.resolve({ pages: [] }),
      },
      doc,
    );
    await import("../../src/renderer/src/commands/app");
    const pdfPath = "../../src/renderer/src/viewer/PdfView.tsx";
    const headerPath = "../../src/renderer/src/viewer/ViewerHeader.tsx";
    const handlesPath = "../../src/renderer/src/commands/handles.ts";
    const { PdfView } = await import(pdfPath);
    const { ViewerFrameContext } = await import(headerPath);
    const { viewerHandleInUse, ViewerTabContext } = await import(handlesPath);

    const target: ViewerTarget = { documentId: doc.id, request: 1 };
    const frame = {
      document: doc,
      target,
      tabId: TAB_ID,
      preview: false,
      keep: () => undefined,
    };

    await act(() =>
      view.root.render(
        createElement(
          ViewerTabContext.Provider,
          { value: TAB_ID },
          createElement(
            ViewerFrameContext.Provider,
            { value: frame },
            createElement(PdfView, { document: doc, target }),
          ),
        ),
      ),
    );
    await settled();

    await act(() => viewerHandleInUse("find", null)?.open());
    await setInput(view.container, "pdf-find-field", "agree");
    await settled();
    expect(textOf(view.container, "pdf-find-count")).toBe("1 of 3");

    // Hold the async PDF search while typing "agreement", then press Enter before it resolves.
    pdfState.holdSearch = true;
    await setInput(view.container, "pdf-find-field", "agreement");
    expect(textOf(view.container, "pdf-find-count")).toBe("");
    await pressEnter(view.container, "pdf-find-field", false);
    expect(textOf(view.container, "pdf-find-count")).toBe("");

    // Release the async search: lands on 2 of 3 (first match 0 + 1 held step), then Shift+Enter returns to 1 of 3.
    pdfState.holdSearch = false;
    for (const release of pdfState.releaseSearch.splice(0)) release();
    await settled();
    expect(textOf(view.container, "pdf-find-count")).toBe("2 of 3");

    await pressEnter(view.container, "pdf-find-field", true);
    expect(textOf(view.container, "pdf-find-count")).toBe("1 of 3");
  });
});
