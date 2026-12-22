/**
 * Renderer follow-up fixes for the one Check (#4188):
 * - A workbook mark with no cell shows the sheet's name instead of the sheet's whole text.
 * - An older version opened from a Citation shows the marks/check of the version on screen, or none,
 *   never the current version's.
 * - PDF check underlines survive quote, annotation, and Find in Document highlights (and clearing them).
 */
import { act, createElement, useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createElement as createYElement } from "../../src/core/answers/blocks";
import { markSentence } from "../../src/core/answers/checks/sentences";
import {
  type Annotation,
  type CheckDoc,
  type CheckItem,
  type ClaimCheckAttributes,
  type Document,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import type { FileCheckMark, FileCheckView } from "../../src/renderer/src/fileCheck";
import type { ViewerTarget } from "../../src/renderer/src/store";
import { writeVerification } from "../../src/shared/verification";
import { mountViewerDom } from "../helpers/viewerDom";

const pdfMocks = vi.hoisted(() => {
  // React checks canUseDOM and `"oninput" in document` once as react-dom loads (#2302).
  if (!("window" in globalThis)) {
    const stubDoc = { oninput: null, createElement: () => ({ oninput: null, style: {} }) };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
  return {
    pageText: "Spring tides happen at new and full moon.",
    pageCount: 1,
    firstOnly: false,
    held: new Set<number>(),
    failed: new Set<number>(),
    release: new Map<number, () => void>(),
    texts: new Map<number, string>(),
  };
});

vi.mock("../../src/renderer/src/viewer/pdfjs", () => {
  const fakePage = (page: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 400 * scale, height: 600 * scale }),
    render: () => ({
      promise: pdfMocks.failed.has(page)
        ? Promise.reject(new Error("Drawing failed"))
        : pdfMocks.held.has(page)
          ? new Promise<void>((resolve) => pdfMocks.release.set(page, resolve))
          : Promise.resolve(),
      cancel: () => undefined,
    }),
    getTextContent: async () => ({
      items: [{ str: pdfMocks.texts.get(page) ?? pdfMocks.pageText, hasEOL: true }],
    }),
    getAnnotations: async () => [],
    cleanup: () => undefined,
  });
  const fakePdf = {
    get numPages() {
      return pdfMocks.pageCount;
    },
    getPage: async (page: number) => fakePage(page),
    getOutline: async () => null,
    getSignatures: async () => [],
  };
  const fakePdfJs = {
    RenderingCancelledException: class extends Error {},
    TextLayer: class {
      textDivs: HTMLElement[] = [];
      textContentItemsStr: string[] = [];
      private container: HTMLElement;
      private text: string;
      constructor({
        container,
        textContentSource,
      }: { container: HTMLElement; textContentSource: { items: { str?: string }[] } }) {
        this.container = container;
        this.text = textContentSource.items[0]?.str ?? "";
      }
      async render() {
        const span = this.container.ownerDocument.createElement("span");
        span.textContent = this.text;
        this.container.append(span);
        this.textDivs = [span];
        this.textContentItemsStr = [this.text];
      }
      cancel() {}
    },
  };
  return {
    loadPdfJs: async () => fakePdfJs,
    openPdf: () => ({ promise: Promise.resolve(fakePdf), destroy: () => Promise.resolve() }),
    isMissingDocumentError: () => false,
    isPasswordError: () => false,
  };
});

/** Builds an encoded Yjs file-check document holding one unsupported claim sentence. */
function makeCheckDoc(documentId: string, contentHash: string, sentence: string): CheckDoc {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const paragraph = createYElement({
    type: "paragraph",
    attrs: { id: `blk-${contentHash}` },
    content: [{ type: "text", text: sentence }],
  });
  blocks.insert(0, [paragraph]);
  const attrs: ClaimCheckAttributes = {
    id: `chk-${contentHash}`,
    request: "req-1",
    action: "check-against-documents",
    state: "unsupported",
    reason: null,
    detail: null,
    providerId: "ollama",
    modelId: "local-model",
    text: sentence,
    evidence: null,
    says: "No source backs this.",
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-06T00:00:00.000Z",
  };
  markSentence(paragraph, 0, sentence.length, attrs);
  writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
    documentId,
    documentName: "Sample",
    pages: { [`blk-${contentHash}`]: 1 },
    claims: null,
    comments: false,
  });
  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return {
    targetId: `file:${contentHash}`,
    of: { kind: "file", documentId, contentHash },
    state,
  };
}

const settled = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    for (let turn = 0; turn < 12; turn++) await Promise.resolve();
  });

const pdfDocument = (contentHash = "hash-v2"): Document =>
  ({
    id: "doc-1",
    name: "Harbour.pdf",
    title: "Harbour",
    path: "/tmp/Harbour.pdf",
    kind: "pdf",
    status: "ready",
    fileStatus: "available",
    contentHash,
    failure: null,
    speakers: null,
    tags: [],
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  }) as unknown as Document;

const bridge = {
  readCheckDoc: async (_item: CheckItem): Promise<CheckDoc | null> => null,
  readVersionText: async (): Promise<unknown> => null,
  readCitedPage: async (): Promise<unknown> => null,
  listAnnotations: async (): Promise<Annotation[]> => [],
  readScannedText: async (): Promise<{ pages: unknown[] }> => ({ pages: [] }),
};

describe("one Check renderer follow-ups (#4188)", () => {
  let mounted: ReturnType<typeof mountViewerDom> | null = null;
  let restoreGeometry: () => void = () => undefined;
  const dom = () => {
    if (!mounted) throw new Error("viewer DOM not mounted");
    return mounted;
  };

  beforeEach(() => {
    pdfMocks.pageCount = 1;
    pdfMocks.firstOnly = false;
    pdfMocks.held.clear();
    pdfMocks.failed.clear();
    pdfMocks.release.clear();
    pdfMocks.texts.clear();
    bridge.readCheckDoc = async () => null;
    bridge.readVersionText = async () => null;
    bridge.readCitedPage = async () => null;
    bridge.listAnnotations = async () => [];
    bridge.readScannedText = async () => ({ pages: [] });
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      readCheckDoc: (item: CheckItem) => bridge.readCheckDoc(item),
      readVersionText: () => bridge.readVersionText(),
      readCitedPage: () => bridge.readCitedPage(),
      listAnnotations: () => bridge.listAnnotations(),
      readScannedText: () => bridge.readScannedText(),
    });
    Object.defineProperty(document, "getSelection", { value: () => null, configurable: true });
    Object.assign(document, { oninput: null });
    Object.assign(window, { getSelection: () => null });
    const inputProto = (window as unknown as { HTMLInputElement?: { prototype: object } })
      .HTMLInputElement?.prototype;
    if (inputProto && !("select" in inputProto)) {
      Object.assign(inputProto, { select: () => undefined });
    }
    // linkedom's Range lacks setStart/setEnd/surroundContents used by domQuote.markText.
    Object.defineProperty(document, "createRange", {
      configurable: true,
      value: () => {
        let startNode: Text | null = null;
        let startOffset = 0;
        let endOffset = 0;
        return {
          setStart(node: Text, offset: number) {
            startNode = node;
            startOffset = offset;
          },
          setEnd(_node: Text, offset: number) {
            endOffset = offset;
          },
          surroundContents(wrapper: HTMLElement) {
            if (!startNode?.parentNode) return;
            const parent = startNode.parentNode;
            const text = startNode.data;
            const before = text.slice(0, startOffset);
            const middle = text.slice(startOffset, endOffset);
            const after = text.slice(endOffset);
            if (before) parent.insertBefore(document.createTextNode(before), startNode);
            wrapper.append(document.createTextNode(middle));
            parent.insertBefore(wrapper, startNode);
            if (after) parent.insertBefore(document.createTextNode(after), startNode);
            parent.removeChild(startNode);
          },
        };
      },
    });
    vi.stubGlobal("getComputedStyle", () => ({
      fontStyle: "normal",
      fontWeight: "400",
      fontSize: "14px",
      fontFamily: "sans-serif",
      getPropertyValue: () => "",
    }));
    vi.stubGlobal("navigator", {
      platform: "Linux",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
      languages: ["en"],
      maxTouchPoints: 0,
    });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        private callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element) {
          this.callback(
            [
              {
                isIntersecting:
                  !pdfMocks.firstOnly || (target as HTMLElement).dataset.pageNumber === "1",
                target,
              } as IntersectionObserverEntry,
            ],
            this as unknown as IntersectionObserver,
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(async () => {
    if (mounted) {
      await act(() => mounted?.root.render(null));
      await new Promise((resolve) => setTimeout(resolve, 10));
      await mounted.unmount();
      mounted = null;
    }
    restoreGeometry();
    restoreGeometry = () => undefined;
    vi.unstubAllGlobals();
  });

  // protects=a workbook mark without a cell shows the sheet's name (EN and ZH) instead of the sheet's whole text (#4188); fails_when=the whole sheet text or Row 1 appears in .file-check-place
  // protects=Next goes round what needs a look in the file's order; fails_when=it stops at the last, goes to a supported one, or offers the one that is open
  test("Next on a file's sentence card goes round what needs a look (#4972)", async () => {
    const path = "../../src/renderer/src/viewer/fileClaims";
    const { nextToLook } = await import(path);
    const mark = (checkId: string, state = "look") => ({ checkId, state });
    const marks = [mark("a"), mark("b", "supported"), mark("c", "contradicted")];
    expect(nextToLook(marks, "a").checkId).toBe("c");
    expect(nextToLook(marks, "c").checkId).toBe("a");
    expect(nextToLook([mark("a")], "a")).toBeUndefined();
  });

  test("FileCheckList shows the sheet name instead of whole sheet text for a workbook mark with no cell", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    await act(() => {
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [],
        settings: { language: "en", device: {} } as never,
      });
    });
    const listPath = "../../src/renderer/src/viewer/FileCheckList.tsx";
    const { FileCheckList } = await import(listPath);
    const drawn = { heading: "claim.state.not-checked", quiet: false, wash: null } as const;
    const marks: FileCheckMark[] = [
      { ...drawn, checkId: "c1", blockId: "heading-1", text: "Costs", state: "look", page: 1 },
      { ...drawn, checkId: "c2", blockId: null, text: "预算", state: "look", page: 2 },
      {
        ...drawn,
        checkId: "c3",
        blockId: "cell-b2",
        text: "14000",
        state: "contradicted",
        page: 1,
      },
    ];
    const file = {
      checkDoc: { targetId: "file:doc-xlsx" },
      marks,
      cellNames: { "cell-b2": "Rent · 2026" },
      verification: {
        documentId: "doc-xlsx",
        documentName: "Budget.xlsx",
        pages: { "heading-1": 1, "cell-b2": 1 },
        claims: null,
        comments: false,
        sheets: {
          "1": 'Sheet "Costs":\nRow 1: Item | 2026\nRow 2: Rent | 14000',
          "2": 'Sheet "预算" (A1:C10):\nRow 1: 项目 | 2026年\nRow 2: 房租 | 96000',
        },
        workbook: {
          sheet: "",
          range: null,
          formulaBlocks: [],
          checked: 0,
          unchecked: 0,
          differs: [],
        },
      },
    } as unknown as FileCheckView;

    const { root, container } = dom();
    await act(() =>
      root.render(
        createElement(FileCheckList, {
          kind: "workbook",
          file,
          everyResult: true,
          goTo: () => undefined,
          onShown: () => undefined,
        }),
      ),
    );

    const places = [...container.querySelectorAll(".file-check-place")].map((el) => el.textContent);
    expect(places).toEqual(["Rent · 2026", "Costs", "预算"]);
    expect(container.textContent).not.toContain("Row 1:");
    expect(container.textContent).not.toContain('Sheet "');
  });

  // protects=a sum that leaves out the figure beside its range has a row that goes to it, and "none differ" isn't said (#4972); fails_when=no row, the wrong place, or the line reads as if everything were fine
  test.each([
    {
      language: "en",
      summary: ["2 formulas worked out again", "1 leaves out a figure beside it"],
      row: "All stations · Build cost leaves out Railway Station (52,000)",
      fine: "none differ",
    },
    {
      language: "zh-CN",
      summary: ["已重新计算 2 个公式", "1 个没有算进旁边的数字"],
      row: "All stations · Build cost没有算进Railway Station（52,000）",
      fine: "结果都一致",
    },
  ])("the workbook card names a sum that leaves a row out ($language)", async (words) => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    await act(() => {
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [],
        settings: { language: words.language, device: {} } as never,
      });
    });
    const listPath = "../../src/renderer/src/viewer/FileCheckList.tsx";
    const { FileCheckList } = await import(listPath);
    const { differsOf } = await import("../../src/renderer/src/noteState");
    const verification = {
      documentId: "doc-xlsx",
      documentName: "Costs.xlsx",
      pages: { "cell-b6": 2 },
      claims: null,
      comments: false,
      workbook: {
        sheet: "",
        range: null,
        formulaBlocks: ["cell-b6", "cell-b7"],
        cells: { "cell-b6": "Costs!B6" },
        checked: 2,
        unchecked: 0,
        differs: [],
        leftOut: [
          {
            blockId: "cell-b6",
            cell: "Costs!B6",
            quote: "All stations\t108,500",
            figures: [{ heading: "Railway Station", shown: "52,000" }],
            more: 0,
          },
        ],
      },
    };
    const goTo = vi.fn();
    const claimsPath = "../../src/renderer/src/viewer/fileClaims";
    const { useAskedPlaces } = await import(claimsPath);
    const { root, container } = dom();
    await act(() =>
      root.render(
        createElement(FileCheckList, {
          kind: "workbook",
          file: {
            marks: [],
            cellNames: { "cell-b6": "All stations · Build cost" },
            checkDoc: { targetId: "file:costs" },
            verification,
          } as unknown as FileCheckView,
          everyResult: false,
          goTo,
          onShown: () => undefined,
        }),
      ),
    );
    const formulas = container.querySelector('[data-testid="file-check-formulas"]');
    for (const part of words.summary) expect(formulas?.textContent).toContain(part);
    expect(formulas?.textContent).not.toContain(words.fine);
    const rows = [...container.querySelectorAll<HTMLElement>('[data-testid="file-check-formula"]')];
    expect(rows.map((row) => row.textContent)).toEqual([words.row]);
    await act(() => rows[0]?.click());
    expect(goTo).not.toHaveBeenCalled();
    expect(Object.values(useAskedPlaces.getState().byTab)).toEqual([
      { checkId: "left-out:cell-b6" },
    ]);
    expect(differsOf(verification)).toBe(1);
  });

  // protects=opening an older version from a Citation shows only that version's check/marks (or none), never the current version's (#4188); fails_when=current version's check or marks appear on an older version
  test("older version opened from a Citation shows its own version's marks or none, never current version's", async () => {
    const v2Doc = makeCheckDoc("doc-1", "hash-v2", "Current version claim.");
    const v1Doc = makeCheckDoc("doc-1", "hash-v1", "Older version claim.");
    const readCalls: CheckItem[] = [];
    let v1Check: CheckDoc | null = null;
    let versionTextOk = true;
    bridge.readCheckDoc = async (item: CheckItem) => {
      readCalls.push(item);
      if (item.kind !== "file") return null;
      if (item.contentHash === "hash-v1") return v1Check;
      return v2Doc;
    };
    bridge.readVersionText = async () => {
      if (!versionTextOk) throw new Error("read failed");
      return {
        versionAt: "2026-12-01T00:00:00.000Z",
        pages: [{ page: 1, text: "Older version claim.", kind: "page" }],
      };
    };
    bridge.readCitedPage = async () => null;
    const doc = pdfDocument("hash-v2");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useConversations } = await import("../../src/renderer/src/conversations");
    await act(() => {
      useConversations.setState({ list: [], openId: null } as never);
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [doc],
        keptCitationTexts: [],
        settings: { language: "en", device: {} } as never,
      });
    });

    const headerPath = "../../src/renderer/src/viewer/ViewerHeader.tsx";
    const citedPath = "../../src/renderer/src/viewer/CitedVersionView.tsx";
    const marksPath = "../../src/renderer/src/viewer/FileCheckMarks.tsx";
    const { DocumentToolbar, ViewerFrameContext } = await import(headerPath);
    const { CitedVersionView } = await import(citedPath);
    const { FileCheckMarks } = await import(marksPath);

    const target: ViewerTarget = {
      documentId: doc.id,
      request: 1,
      pageFrom: 1,
      pageTo: 1,
      quote: "Older version claim.",
      citation: {
        check: "found",
        contentHash: "hash-v1",
        pageFrom: 1,
        pageTo: 1,
      },
    };
    const frame = { document: doc, target, tabId: "tab-1", preview: false, keep: () => undefined };

    const { root, container } = dom();

    // 1. Older version with no check (while current version v2 IS checked): toolbar never asks for v2.
    await act(() =>
      root.render(
        createElement(
          ViewerFrameContext.Provider,
          { value: frame },
          createElement(
            DocumentToolbar,
            { showingCited: true },
            createElement(CitedVersionView, { document: doc, target }),
          ),
        ),
      ),
    );
    await settled();
    expect(readCalls.length).toBeGreaterThan(0);
    expect(readCalls.every((each) => each.kind === "file" && each.contentHash === "hash-v1")).toBe(
      true,
    );
    expect(container.querySelector('[data-testid="file-check"]')?.textContent).toBe("Check");

    // 2. Even when reading the older version fails, showingCited holds so v2's check is never shown.
    readCalls.length = 0;
    versionTextOk = false;
    await act(() => root.render(null));
    await act(() =>
      root.render(
        createElement(
          ViewerFrameContext.Provider,
          { value: frame },
          createElement(
            DocumentToolbar,
            { showingCited: true },
            createElement(CitedVersionView, { document: doc, target }),
          ),
        ),
      ),
    );
    await settled();
    expect(readCalls.every((each) => each.kind === "file" && each.contentHash === "hash-v1")).toBe(
      true,
    );
    expect(container.querySelector('[data-testid="file-check"]')?.textContent).toBe("Check");

    // 3. FileCheckMarks pinned to hash-v1: shows nothing when v1 is unchecked, and only v1's mark when checked.
    function MarksHost({ contentHash }: { contentHash: string }) {
      const box = useRef<HTMLDivElement>(null);
      return createElement(
        "div",
        { ref: box },
        createElement("p", null, "Current version claim. Older version claim."),
        createElement(FileCheckMarks, {
          document: doc,
          contentHash,
          root: box,
          layer: box,
          drawn: contentHash,
        }),
      );
    }

    await act(() => root.render(createElement(MarksHost, { contentHash: "hash-v1" })));
    await settled();
    expect(container.querySelectorAll("mark[data-file-check]")).toHaveLength(0);

    v1Check = v1Doc;
    await act(() => root.render(null));
    await act(() => root.render(createElement(MarksHost, { contentHash: "hash-v1" })));
    await settled();
    const markedTexts = [...container.querySelectorAll("mark[data-file-check]")].map(
      (el) => el.textContent,
    );
    expect(markedTexts).toEqual(["Older version claim."]);
  });

  test("a Citation to an undrawn page keeps the old page until the new page paints", async () => {
    pdfMocks.pageCount = 12;
    pdfMocks.firstOnly = true;
    for (const page of [6, 7, 8, 9, 11]) pdfMocks.held.add(page);
    bridge.readScannedText = async () => ({
      pages: [
        {
          page: 8,
          text: pdfMocks.pageText,
          anchors: [
            {
              start: 0,
              end: pdfMocks.pageText.length,
              quad: [0.1, 0.2, 0.8, 0.2, 0.8, 0.3, 0.1, 0.3],
            },
          ],
        },
      ],
    });
    const { commands } = await import("../../src/renderer/src/commands/registry");
    if (!commands.get("viewer.find")) {
      commands.register({
        id: "viewer.find",
        label: "viewer.find.label",
        shortcut: { keys: "CmdOrCtrl+F" },
        group: "open",
        reversible: true,
        run: () => undefined,
      });
    }
    const doc = pdfDocument();
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useAnnotations } = await import("../../src/renderer/src/annotations");
    const { useConversations } = await import("../../src/renderer/src/conversations");
    await act(() => {
      useConversations.setState({ list: [], openId: null } as never);
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [doc],
        keptCitationTexts: [],
        settings: { language: "en", device: {} } as never,
      });
      useAnnotations.setState({ byDocument: { [doc.id]: [] } });
    });
    const prototype = HTMLElement.prototype;
    const names = [
      "offsetTop",
      "offsetHeight",
      "clientHeight",
      "clientWidth",
      "getContext",
      "getBoundingClientRect",
    ];
    const originals = names.map(
      (name) => [name, Object.getOwnPropertyDescriptor(prototype, name)] as const,
    );
    restoreGeometry = () => {
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(prototype, name, descriptor);
        else Reflect.deleteProperty(prototype, name);
      }
    };
    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get() {
        return ((Number(this.dataset.pageNumber) || 1) - 1) * 800;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 600,
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 200,
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 400,
    });
    Object.assign(HTMLElement.prototype, { getContext: () => null });
    const pdfPath = "../../src/renderer/src/viewer/PdfView.tsx";
    const headerPath = "../../src/renderer/src/viewer/ViewerHeader.tsx";
    const { PdfView } = await import(pdfPath);
    const { ViewerFrameContext } = await import(headerPath);
    const { root, container } = dom();
    const show = async (
      request: number,
      pageFrom: number,
      quote?: string,
      pageTo?: number,
      wait = true,
    ) => {
      const target = {
        documentId: doc.id,
        request,
        pageFrom,
        ...(quote && { quote }),
        ...(pageTo && { pageTo }),
      };
      await act(() =>
        root.render(
          createElement(
            ViewerFrameContext.Provider,
            {
              value: {
                document: doc,
                target,
                tabId: "tab-1",
                preview: false,
                keep: () => undefined,
              },
            },
            createElement(PdfView, { document: doc, target }),
          ),
        ),
      );
      if (wait) await settled();
    };
    await show(1, 1);
    const scroller = container.querySelector<HTMLElement>('[data-testid="pdf-scroller"]');
    if (!scroller) throw new Error("Missing PDF view");
    Object.assign(HTMLElement.prototype, {
      getBoundingClientRect(this: HTMLElement) {
        const page = this.closest<HTMLElement>("[data-page-number]");
        const top = page
          ? ((Number(page.dataset.pageNumber) || 1) - 1) * 800 + 400 - scroller.scrollTop
          : 0;
        return {
          x: 0,
          y: top,
          top,
          bottom: top + (page ? 20 : 200),
          left: 0,
          right: 400,
          width: 400,
          height: page ? 20 : 200,
        };
      },
    });
    scroller.scrollTop = 0;
    await show(2, 9);
    expect(scroller.scrollTop).toBe(0);
    expect(pdfMocks.release.has(9)).toBe(true);
    await act(async () => pdfMocks.release.get(9)?.());
    await settled();
    expect(scroller.scrollTop).toBe(6384);

    // An already drawn page moves at once.
    expect(container.querySelector('[data-page-number="9"]')?.getAttribute("data-drawn")).toBe(
      "true",
    );
    scroller.scrollTop = 0;
    await show(3, 9, undefined, undefined, false);
    expect(scroller.scrollTop).toBe(6384);
    await settled();

    // The second request replaces the first while both paints are held.
    await show(4, 7);
    expect(pdfMocks.release.has(7)).toBe(true);
    expect(scroller.scrollTop).toBe(6384);
    expect(container.querySelector('[data-page-number="9"]')?.getAttribute("data-drawn")).toBe(
      "true",
    );
    await show(5, 11);
    expect(pdfMocks.release.has(11)).toBe(true);
    expect(container.querySelector('[data-page-number="9"]')?.getAttribute("data-drawn")).toBe(
      "true",
    );
    await act(async () => pdfMocks.release.get(7)?.());
    await settled();
    expect(scroller.scrollTop).toBe(6384);
    await act(async () => pdfMocks.release.get(11)?.());
    await settled();
    expect(scroller.scrollTop).toBe(7984);

    // Scrolling by hand cancels the pending jump and its quote's later scroll.
    await show(6, 6, "Spring tides happen");
    expect(pdfMocks.release.has(6)).toBe(true);
    await act(() => {
      scroller.scrollTop = 7000;
    });
    await act(async () => pdfMocks.release.get(6)?.());
    await settled();
    expect(scroller.scrollTop).toBe(7000);

    pdfMocks.held.add(10);
    await show(7, 10, "Spring tides happen");
    expect(pdfMocks.release.has(10)).toBe(true);
    await act(() => {
      scroller.scrollTop = 6900;
      scroller.dispatchEvent(new window.Event("scroll", { bubbles: true }));
    });
    await act(async () => pdfMocks.release.get(10)?.());
    await settled();
    expect(scroller.scrollTop).toBe(6900);

    // A page past the end lands at the last page.
    await show(8, 99, "Spring tides happen");
    expect(scroller.scrollTop).toBe(8784);
    expect(container.querySelector("[data-quote-highlight]")).toBeNull();

    // A scanned page's quote is found while paint waits, then centered once drawn.
    await show(9, 8, "Spring tides happen");
    expect(pdfMocks.release.has(8)).toBe(true);
    expect(scroller.scrollTop).toBe(8784);
    await act(async () => pdfMocks.release.get(8)?.());
    await settled();
    expect(container.querySelector('[data-page-number="8"] [data-quote-highlight]')).not.toBeNull();
    expect(scroller.scrollTop).toBeCloseTo(5600 + 400 - 200 / 3);

    // A quote found on a later page of the range waits for that page, too.
    pdfMocks.texts.set(4, "A different page.");
    pdfMocks.held.add(4);
    pdfMocks.held.add(5);
    const beforeRange = scroller.scrollTop;
    await show(10, 4, "Spring tides happen", 5);
    expect(pdfMocks.release.has(4)).toBe(true);
    expect(pdfMocks.release.has(5)).toBe(true);
    await act(async () => pdfMocks.release.get(4)?.());
    await settled();
    expect(scroller.scrollTop).toBe(beforeRange);
    await act(async () => pdfMocks.release.get(5)?.());
    await settled();
    expect(container.querySelector('[data-page-number="5"] [data-quote-highlight]')).not.toBeNull();
    expect(scroller.scrollTop).toBeCloseTo(3200 + 400 - 200 / 3);

    // A failed draw takes the User to the requested page without waiting for the cap.
    pdfMocks.failed.add(3);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await show(11, 3);
    expect(scroller.scrollTop).toBe(1584);
    expect(log).toHaveBeenCalled();
    log.mockRestore();

    // A quote still centers after the time limit has moved to its undrawn page.
    pdfMocks.held.add(2);
    await show(12, 2, "Spring tides happen");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
    expect(scroller.scrollTop).toBe(784);
    await act(async () => pdfMocks.release.get(2)?.());
    await settled();
    expect(scroller.scrollTop).toBeCloseTo(800 + 400 - 200 / 3);
  });

  // protects=PDF check underlines are redrawn after quote, annotation, and Find in Document highlights redraw the page's text layer, and after clearing them (#4188); fails_when=mark[data-file-check] disappears after any highlight or after closing Find
  test("PdfView redraws check underlines after quote, annotation, and Find highlights", async () => {
    const checkDoc = makeCheckDoc("doc-1", "hash-v2", pdfMocks.pageText);
    bridge.readCheckDoc = async () => checkDoc;
    const { commands } = await import("../../src/renderer/src/commands/registry");
    if (!commands.get("viewer.find")) {
      commands.register({
        id: "viewer.find",
        label: "viewer.find.label",
        shortcut: { keys: "CmdOrCtrl+F" },
        group: "open",
        reversible: true,
        run: () => undefined,
      });
    }
    const doc = pdfDocument("hash-v2");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useAnnotations } = await import("../../src/renderer/src/annotations");
    const { useConversations } = await import("../../src/renderer/src/conversations");
    await act(() => {
      useConversations.setState({ list: [], openId: null } as never);
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [doc],
        keptCitationTexts: [],
        settings: { language: "en", device: {} } as never,
      });
      useAnnotations.setState({ byDocument: { [doc.id]: [] } });
    });

    const pdfPath = "../../src/renderer/src/viewer/PdfView.tsx";
    const headerPath = "../../src/renderer/src/viewer/ViewerHeader.tsx";
    const { PdfView } = await import(pdfPath);
    const { ViewerFrameContext } = await import(headerPath);

    const { root, container } = dom();
    const renderPdf = async (target: ViewerTarget) => {
      const frame = {
        document: doc,
        target,
        tabId: "tab-1",
        preview: false,
        keep: () => undefined,
      };
      await act(() =>
        root.render(
          createElement(
            ViewerFrameContext.Provider,
            { value: frame },
            createElement(PdfView, { document: doc, target }),
          ),
        ),
      );
      await settled();
    };

    const checkMarksText = () =>
      [...container.querySelectorAll("mark[data-file-check]")].map((el) => el.textContent).join("");

    // Initial render: check underline covers the sentence.
    await renderPdf({ documentId: doc.id, request: 1 });
    expect(checkMarksText()).toBe(pdfMocks.pageText);

    // 1. Quote highlight redraws the text run: check underline is drawn again.
    await renderPdf({
      documentId: doc.id,
      request: 2,
      pageFrom: 1,
      pageTo: 1,
      quote: "new and full moon",
    });
    expect(container.querySelector("[data-quote-highlight]")).not.toBeNull();
    expect(checkMarksText()).toBe(pdfMocks.pageText);

    // 2. Annotation highlight redraws the text run: check underline stays drawn.
    const annotation = {
      id: "ann-1",
      documentId: doc.id,
      kind: "highlight",
      colour: "yellow",
      quote: "Spring tides",
      note: null,
      pageFrom: 1,
      pageTo: 1,
      anchor: null,
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
    } as unknown as Annotation;
    await act(() => {
      useAnnotations.setState({ byDocument: { [doc.id]: [annotation] } });
    });
    await settled();
    expect(container.querySelector('[data-annotation-id="ann-1"]')).not.toBeNull();
    expect(checkMarksText()).toBe(pdfMocks.pageText);

    // 3. Find in Document match redraws the text run, and closing Find clears it: check underline stays in both states.
    const findButton = container.querySelector<HTMLButtonElement>('[data-testid="pdf-find"]');
    await act(() => findButton?.click());
    await settled();
    const findInput = container.querySelector<HTMLInputElement>('[data-testid="pdf-find-field"]');
    expect(findInput).not.toBeNull();
    await act(() => {
      if (!findInput) return;
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(
        findInput,
        "full moon",
      );
      findInput.dispatchEvent(new window.Event("input", { bubbles: true }));
      findInput.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await settled();
    expect(container.querySelector(".pdf-find-match")).not.toBeNull();
    expect(checkMarksText()).toBe(pdfMocks.pageText);

    const closeFind = container.querySelector<HTMLButtonElement>('[data-testid="pdf-find-close"]');
    await act(() => closeFind?.click());
    await settled();
    expect(container.querySelector(".pdf-find-match")).toBeNull();
    expect(checkMarksText()).toBe(pdfMocks.pageText);

    // Clearing the annotation and quote highlights also keeps the check underline intact.
    await act(() => {
      useAnnotations.setState({ byDocument: { [doc.id]: [] } });
    });
    await renderPdf({ documentId: doc.id, request: 3 });
    expect(container.querySelector("[data-quote-highlight]")).toBeNull();
    expect(container.querySelector('[data-annotation-id="ann-1"]')).toBeNull();
    expect(checkMarksText()).toBe(pdfMocks.pageText);
  });
});
