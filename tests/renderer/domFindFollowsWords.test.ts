import { DOMParser } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Document, DocumentVersionText } from "../../src/core/api";
import type { ViewerTarget } from "../../src/renderer/src/store";
import type { DrawnPage } from "../../src/shared/citedPage";

// React checks `'oninput' in document` once when `react-dom/client` loads.
const bootstrapDoc = new DOMParser().parseFromString(
  "<!doctype html><html><body></body></html>",
  "text/html",
);
Object.assign(bootstrapDoc, { oninput: null });
vi.stubGlobal("document", bootstrapDoc);
vi.stubGlobal("window", bootstrapDoc.defaultView);

const { act, createElement } = await import("react");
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
    getBoundingClientRect: () =>
      ({ top: 100, bottom: 120, left: 0, right: 40, width: 40, height: 20 }) as DOMRect,
    text() {
      if (!range.startContainer || range.startContainer !== range.endContainer) return "";
      return (range.startContainer.textContent ?? "").slice(range.startOffset, range.endOffset);
    },
  };
  return range;
}

class TrackedObserver {
  static active = new Set<TrackedObserver>();
  target: Node | null = null;
  readonly notify: MutationCallback;
  constructor(notify: MutationCallback) {
    this.notify = notify;
  }
  observe(target: Node): void {
    this.target = target;
    TrackedObserver.active.add(this);
  }
  disconnect(): void {
    this.target = null;
    TrackedObserver.active.delete(this);
  }
  takeRecords(): MutationRecord[] {
    return [];
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const TAB_ID = "tab-find";

let mounted: ReturnType<typeof mountViewerDom> | null = null;
let highlights = new Map<string, Set<TrackedRange>>();

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  highlights = new Map();
  TrackedObserver.active.clear();
  vi.useRealTimers();
});

async function setupDom(
  served: () => { status: number; bytes: Uint8Array },
  answers: Record<string, unknown>,
  doc: Document,
) {
  highlights = new Map();
  TrackedObserver.active.clear();
  mounted = mountViewerDom(served, answers);
  const dom = mounted.container.ownerDocument;
  const win = dom.defaultView;
  if (!win) throw new Error("No window.");
  Object.assign(dom, { oninput: null });
  Object.defineProperty(dom, "styleSheets", { value: [] });
  Object.defineProperty(dom, "createRange", { value: makeRange, configurable: true });
  Object.assign(win.Element.prototype, {
    scrollIntoView: () => undefined,
    select: () => undefined,
  });
  vi.stubGlobal("CSS", { escape: (text: string) => text, highlights });
  vi.stubGlobal("Highlight", Set);
  vi.stubGlobal("HTMLDetailsElement", win.HTMLElement);
  vi.stubGlobal("MutationObserver", TrackedObserver);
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
      documents: [doc],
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
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  });

function setQuery(container: HTMLElement, value: string): Promise<void> {
  const field = container.querySelector<HTMLInputElement>('[data-testid="viewer-find-field"]');
  if (!field) throw new Error("No find field.");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  return act(async () => {
    if (setter) setter.call(field, value);
    else field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function clickTestId(container: HTMLElement, testId: string): Promise<void> {
  const el = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!el) throw new Error(`Missing [data-testid="${testId}"].`);
  return act(async () => {
    el.dispatchEvent(new Event("click", { bubbles: true }));
  });
}

const countText = (container: HTMLElement) =>
  container.querySelector('[data-testid="viewer-find-count"]')?.textContent ?? null;

const highlightedRanges = (name: "viewer-find" | "viewer-find-current") => [
  ...(highlights.get(name)?.values() ?? []),
];

describe("Find in Document follows replaced roots and closed-mode edits (#1464)", () => {
  test("CitedVersionView updates count, live highlights, and observer when another cited place opens in the same tab", async () => {
    const doc = {
      id: "doc-cited",
      name: "Harbour report",
      title: "Harbour report",
      path: "/tmp/Harbour report.txt",
      kind: "text",
      status: "ready",
      contentHash: "hash-current",
      failure: null,
      speakers: null,
      tags: [],
      web: null,
    } as unknown as Document;

    const pendingText = new Map<number, Deferred<DocumentVersionText | null>>();
    const pendingPage = new Map<number, Deferred<DrawnPage | null>>();
    const nextRequest = (page: number) => {
      const text = deferred<DocumentVersionText | null>();
      const picture = deferred<DrawnPage | null>();
      pendingText.set(page, text);
      pendingPage.set(page, picture);
      return { text, picture };
    };

    const view = await setupDom(
      () => ({ status: 404, bytes: new Uint8Array() }),
      {
        listVersions: () => Promise.resolve([]),
        readVersionText: ({ pageFrom }: { pageFrom: number | null }) =>
          pendingText.get(pageFrom ?? 0)?.promise ?? Promise.resolve(null),
        readCitedPage: ({ pageFrom }: { pageFrom: number | null }) =>
          pendingPage.get(pageFrom ?? 0)?.promise ?? Promise.resolve(null),
      },
      doc,
    );

    const citedPath = "../../src/renderer/src/viewer/CitedVersionView.tsx";
    const headerPath = "../../src/renderer/src/viewer/ViewerHeader.tsx";
    const handlesPath = "../../src/renderer/src/commands/handles.ts";
    const { CitedVersionView } = await import(citedPath);
    const { ViewerFrameContext } = await import(headerPath);
    const { viewerHandleInUse, ViewerTabContext } = await import(handlesPath);

    const showTarget = (pageFrom: number, request: number) => {
      const target: ViewerTarget = {
        documentId: doc.id,
        request,
        pageFrom,
        pageTo: pageFrom,
        citation: {
          check: "found",
          contentHash: "hash-old",
          pageFrom,
          pageTo: pageFrom,
        },
      };
      const frame = {
        document: doc,
        target,
        tabId: TAB_ID,
        preview: false,
        keep: () => undefined,
      };
      return act(() =>
        view.root.render(
          createElement(
            ViewerTabContext.Provider,
            { value: TAB_ID },
            createElement(
              ViewerFrameContext.Provider,
              { value: frame },
              createElement(CitedVersionView, { document: doc, target }),
            ),
          ),
        ),
      );
    };

    // Place A loads, Find opens on it and steps to its second match.
    const placeA = nextRequest(1);
    await showTarget(1, 1);
    await settled();
    placeA.text.resolve({
      documentId: doc.id,
      contentHash: "hash-old",
      versionAt: "2026-01-01T00:00:00.000Z",
      pages: [
        {
          page: 1,
          kind: "lines",
          label: null,
          text: "The tide turned. The tide rose. The tide peaked.",
        },
      ],
    });
    placeA.picture.resolve(null);
    await settled();

    await act(() => viewerHandleInUse("find", null)?.open());
    await setQuery(view.container, "tide");
    expect(countText(view.container)).toBe("1 of 3");
    await clickTestId(view.container, "viewer-find-next");
    expect(countText(view.container)).toBe("2 of 3");
    const rootA = [...TrackedObserver.active][0]?.target ?? null;
    expect(rootA).not.toBeNull();

    // Place B of the same Document opens in the same tab: loading unmounts A, then ready mounts B.
    const placeB = nextRequest(2);
    await showTarget(2, 2);
    await settled();
    expect(view.container.querySelector('[data-testid="viewer-cited"]')).toBeNull();
    placeB.text.resolve({
      documentId: doc.id,
      contentHash: "hash-old",
      versionAt: "2026-01-01T00:00:00.000Z",
      pages: [{ page: 2, kind: "lines", label: null, text: "The tide fell. Another tide came." }],
    });
    placeB.picture.resolve(null);
    await settled();

    const citedB = view.container.querySelector<HTMLElement>('[data-testid="viewer-cited"]');
    expect(citedB?.textContent).toContain("The tide fell.");
    expect(countText(view.container)).toBe("1 of 2");
    const allB = highlightedRanges("viewer-find");
    expect(allB).toHaveLength(2);
    for (const range of allB) {
      expect(range.text()).toBe("tide");
      expect(range.startContainer?.isConnected).toBe(true);
      expect(citedB?.contains(range.startContainer ?? null)).toBe(true);
    }
    const currentB = highlightedRanges("viewer-find-current");
    expect(currentB).toHaveLength(1);
    expect(currentB[0]).toBe(allB[0]);

    // Observer moved from detached A to live B, reacts to B's mutations, and new queries search B.
    const observerB = [...TrackedObserver.active].find(
      (observer) => observer.target !== null && citedB?.contains(observer.target),
    );
    expect([...TrackedObserver.active].map((observer) => observer.target)).not.toContain(rootA);
    expect(observerB).toBeDefined();
    vi.useFakeTimers();
    const extra = view.container.ownerDocument.createElement("p");
    extra.textContent = "Third tide.";
    observerB?.target?.appendChild(extra);
    await act(async () => {
      observerB?.notify([], observerB as unknown as MutationObserver);
      await vi.advanceTimersByTimeAsync(200);
    });
    vi.useRealTimers();
    expect(countText(view.container)).toBe("1 of 3");

    await setQuery(view.container, "rose");
    expect(countText(view.container)).toBe("No matches");
    expect(highlightedRanges("viewer-find")).toHaveLength(0);

    await setQuery(view.container, "fell");
    expect(countText(view.container)).toBe("1 of 1");
    expect(highlightedRanges("viewer-find")[0]?.text()).toBe("fell");
    expect(citedB?.contains(highlightedRanges("viewer-find")[0]?.startContainer ?? null)).toBe(
      true,
    );

    // Place C with a saved page picture also updates Find's root to the picture's text layer.
    await setQuery(view.container, "tide");
    const placeC = nextRequest(3);
    await showTarget(3, 3);
    await settled();
    placeC.text.resolve({
      documentId: doc.id,
      contentHash: "hash-old",
      versionAt: "2026-01-01T00:00:00.000Z",
      pages: [{ page: 3, kind: "page", label: null, text: "The tide ebbed." }],
    });
    placeC.picture.resolve({
      data: new Uint8Array([1, 2, 3]),
      type: "image/png",
      width: 400,
      height: 200,
      text: [{ text: "The tide ebbed.", box: { x: 20, y: 20, width: 140, height: 20 } }],
    });
    await settled();

    const citedC = view.container.querySelector<HTMLElement>('[data-testid="viewer-cited"]');
    expect(countText(view.container)).toBe("1 of 1");
    const allC = highlightedRanges("viewer-find");
    expect(allC).toHaveLength(1);
    expect(allC[0]?.text()).toBe("tide");
    expect(citedC?.contains(allC[0]?.startContainer ?? null)).toBe(true);
  });

  test("reopening Find after toggling Markdown source and formatted mode refreshes counts and highlights", async () => {
    const markdown = "[tide](https://tide.test) and **tide**";
    const doc = {
      id: "doc-md",
      name: "Survey notes",
      title: "Survey notes",
      path: "/tmp/Survey notes.md",
      kind: "markdown",
      status: "ready",
      contentHash: "hash-md",
      failure: null,
      speakers: null,
      tags: [],
      web: null,
    } as unknown as Document;

    const view = await setupDom(
      () => ({ status: 200, bytes: new TextEncoder().encode(markdown) }),
      { listVersions: () => Promise.resolve([]) },
      doc,
    );

    const textPath = "../../src/renderer/src/viewer/TextView.tsx";
    const headerPath = "../../src/renderer/src/viewer/ViewerHeader.tsx";
    const handlesPath = "../../src/renderer/src/commands/handles.ts";
    const { TextView } = await import(textPath);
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
            createElement(TextView, { document: doc, target }),
          ),
        ),
      ),
    );
    await settled();

    const viewer = view.container.querySelector<HTMLElement>('[data-testid="viewer-text"]');
    expect(viewer?.dataset.view).toBe("formatted");
    const column = viewer?.querySelector("article > div") ?? null;
    expect(column).not.toBeNull();

    await act(() => viewerHandleInUse("find", null)?.open());
    await setQuery(view.container, "tide");
    expect(countText(view.container)).toBe("1 of 2");
    expect(highlightedRanges("viewer-find")).toHaveLength(2);

    // Close Find, switch to source mode on the same root element, then reopen Find.
    await clickTestId(view.container, "viewer-find-close");
    expect(view.container.querySelector('[data-testid="viewer-find-bar"]')).toBeNull();
    expect(highlightedRanges("viewer-find")).toHaveLength(0);

    await act(() => viewerHandleInUse("markdown", null)?.toggle());
    expect(viewer?.dataset.view).toBe("source");
    expect(viewer?.querySelector("article > div")).toBe(column);

    await act(() => viewerHandleInUse("find", null)?.open());
    expect(countText(view.container)).toBe("1 of 3");
    const sourceRanges = highlightedRanges("viewer-find");
    expect(sourceRanges).toHaveLength(3);
    for (const range of sourceRanges) {
      expect(range.text()).toBe("tide");
      expect(range.startContainer?.isConnected).toBe(true);
      expect(viewer?.contains(range.startContainer ?? null)).toBe(true);
    }

    // Close Find, switch back to formatted mode, then reopen Find.
    await clickTestId(view.container, "viewer-find-close");
    await act(() => viewerHandleInUse("markdown", null)?.toggle());
    expect(viewer?.dataset.view).toBe("formatted");
    await act(() => viewerHandleInUse("find", null)?.open());
    expect(countText(view.container)).toBe("1 of 2");
    const formattedRanges = highlightedRanges("viewer-find");
    expect(formattedRanges).toHaveLength(2);
    for (const range of formattedRanges) {
      expect(range.startContainer?.isConnected).toBe(true);
      expect(viewer?.contains(range.startContainer ?? null)).toBe(true);
    }
  });
});
