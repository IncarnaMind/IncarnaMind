/**
 * Real-overlay tests for queued area captures in `AreaOverlay` (src/renderer/src/viewer/areaSelection.tsx; #1741):
 * - Waiting areas resolve against the page's box measured at their turn across zoom (0.8, 1.25, 1.5),
 *   scroll, zoom + scroll together, and Viewer resize, matching the drawn page fraction within 1 px.
 * - Unmeasurable, detached, or off-page areas refuse with `viewer.area.outOfView` and never capture.
 * - Separate Viewers own independent queues (a blocked capture in one never stalls another).
 * - Unmounting (closing the tab) while captures wait stops queued captures and delivers zero chips.
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";
import { TranslatableError } from "../../src/core/errors";
import { describeError } from "../../src/renderer/src/errors";

const captureAreaMock = vi.hoisted(() => vi.fn());
const citeSelectionMock = vi.hoisted(() => vi.fn());
const preparePictureMock = vi.hoisted(() => vi.fn());
const putQuoteInComposerMock = vi.hoisted(() => vi.fn());
const reportErrorMock = vi.hoisted(() => vi.fn());

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    citeSelection: citeSelectionMock,
    annotationCounts: () => Promise.resolve({}),
    on: () => () => undefined,
  },
  files: {
    captureArea: captureAreaMock,
  },
}));

vi.mock("../../src/renderer/src/annotationActions", () => ({
  highlightArea: vi.fn(),
}));

vi.mock("../../src/renderer/src/annotations", () => ({
  useAnnotations: {
    getState: () => ({ colour: "yellow" }),
  },
}));

vi.mock("../../src/renderer/src/pictureFile", () => ({
  preparePicture: preparePictureMock,
}));

vi.mock("../../src/renderer/src/viewer/selectionActions", () => ({
  putQuoteInComposer: putQuoteInComposerMock,
}));

vi.mock("../../src/renderer/src/ownAiPanel", () => ({
  useNoAiConnected: () => false,
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: {
    getState: () => ({
      reportError: reportErrorMock,
    }),
  },
}));

vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: string) => key,
  translateNow: (key: string) => key,
}));

class FakeDOMRect {
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x;
    this.y = y;
    this.left = x;
    this.top = y;
    this.width = width;
    this.height = height;
    this.right = x + width;
    this.bottom = y + height;
  }
  toJSON() {
    return {};
  }
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const PNG_BYTES = new Uint8Array([137, 80, 78, 71]);

function deferredBytes() {
  let resolve!: (bytes: Uint8Array) => void;
  const promise = new Promise<Uint8Array>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeDoc(id: string): Document {
  return {
    id,
    name: `${id}.pdf`,
    kind: "pdf",
    contentHash: "hash-1",
    status: "ready",
    fileStatus: "available",
  } as unknown as Document;
}

let activeRoots: Root[] = [];
let elementAtPointImpl: (x: number, y: number) => Element | null = () => null;

beforeEach(() => {
  activeRoots = [];
  captureAreaMock.mockReset();
  citeSelectionMock.mockReset();
  preparePictureMock.mockReset();
  putQuoteInComposerMock.mockReset();
  reportErrorMock.mockReset();

  citeSelectionMock.mockImplementation(async (input: { area?: unknown; unit?: number | null }) => ({
    quote: "area quote",
    pageFrom: input.unit ?? 1,
    pageTo: input.unit ?? 1,
    location: "p. 1",
    check: null,
    checkReason: null,
  }));
  preparePictureMock.mockResolvedValue({
    picture: { src: "data:image/png;base64,iVBORw==", width: 100, height: 60 },
  });

  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  Object.assign(window, {
    innerWidth: 1600,
    innerHeight: 1200,
    devicePixelRatio: 1,
    DOMRect: FakeDOMRect,
  });
  Object.defineProperty(document, "createTreeWalker", {
    configurable: true,
    value: () => ({ nextNode: () => null }),
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) => elementAtPointImpl(x, y),
  });
  Object.defineProperty(window.HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(window.HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(window.HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: () => undefined,
  });

  const globals: Record<string, unknown> = {
    document,
    window,
    DOMRect: FakeDOMRect,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    Event: window.Event,
    getComputedStyle: () => ({
      overflow: "visible",
      overflowX: "visible",
      overflowY: "visible",
    }),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
});

afterEach(async () => {
  for (const root of activeRoots) {
    await act(() => root.unmount());
  }
  activeRoots = [];
  vi.unstubAllGlobals();
});

async function mountViewer(docId: string, initialPage: Box, viewport: Box) {
  const section = globalThis.document.createElement("section");
  const page = globalThis.document.createElement("div");
  page.dataset.areaUnit = "1";
  section.append(page);
  globalThis.document.body.append(section);

  let pageBox: Box = { ...initialPage };
  let sectionBox: Box = { ...viewport };

  Object.defineProperty(page, "getBoundingClientRect", {
    configurable: true,
    value: () => new FakeDOMRect(pageBox.left, pageBox.top, pageBox.width, pageBox.height),
  });
  Object.defineProperty(section, "getBoundingClientRect", {
    configurable: true,
    value: () =>
      new FakeDOMRect(sectionBox.left, sectionBox.top, sectionBox.width, sectionBox.height),
  });

  const modPath = "../../src/renderer/src/viewer/areaSelection.tsx";
  const { AreaOverlay, AreaModeContext } = (await import(modPath)) as {
    AreaOverlay: ComponentType<{ section: HTMLElement | null; document: Document }>;
    AreaModeContext: React.Context<{
      active: boolean;
      setActive: (active: boolean) => void;
      purpose: "ask" | "highlight";
      setPurpose: (purpose: "ask" | "highlight") => void;
    } | null>;
  };

  const host = globalThis.document.createElement("div");
  section.append(host);
  const root = createRoot(host);
  activeRoots.push(root);

  const modeValue = {
    active: true,
    setActive: vi.fn(),
    purpose: "ask" as const,
    setPurpose: vi.fn(),
  };

  await act(() => {
    root.render(
      createElement(
        AreaModeContext.Provider,
        { value: modeValue },
        createElement(AreaOverlay, { section, document: makeDoc(docId) }),
      ),
    );
  });

  const dispatchPointer = (type: string, clientX: number, clientY: number) => {
    const ev = new globalThis.Event(type, { bubbles: true, cancelable: true });
    Object.assign(ev, { button: 0, clientX, clientY, pointerId: 1, altKey: false });
    section.dispatchEvent(ev);
  };

  const drawFraction = async (frac: { x: number; y: number; width: number; height: number }) => {
    elementAtPointImpl = () => page;
    const x1 = pageBox.left + frac.x * pageBox.width;
    const y1 = pageBox.top + frac.y * pageBox.height;
    const x2 = x1 + frac.width * pageBox.width;
    const y2 = y1 + frac.height * pageBox.height;
    await act(async () => {
      dispatchPointer("pointerdown", x1, y1);
      dispatchPointer("pointermove", x2, y2);
      dispatchPointer("pointerup", x2, y2);
      await Promise.resolve();
    });
  };

  return {
    section,
    page,
    setPageBox: (next: Box) => {
      pageBox = { ...next };
    },
    getPageBox: () => ({ ...pageBox }),
    setSectionBox: (next: Box) => {
      sectionBox = { ...next };
    },
    drawFraction,
    unmount: async () => {
      await act(() => root.unmount());
      activeRoots = activeRoots.filter((r) => r !== root);
    },
  };
}

async function flushMicrotasks(turns = 12): Promise<void> {
  await act(async () => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  });
}

describe("AreaOverlay queued capture resolution (#1741)", () => {
  const BASE_VIEWPORT: Box = { left: 0, top: 0, width: 1600, height: 1200 };
  const BASE_PAGE: Box = { left: 100, top: 60, width: 500, height: 800 };
  const TARGET_FRACTION = { x: 0.2, y: 0.5, width: 0.3, height: 0.1 };

  // protects=a queued area resolves against the zoomed page box at its turn rather than stale CSS pixels from when it was drawn (#1741); fails_when=relativeRectOf stores CSS pixel offsets instead of fractions of page width and height
  test.each([0.8, 1.25, 1.5])(
    "zoom to %sx before a waiting area's turn captures the same page fraction within 1 px",
    async (zoom) => {
      const first = deferredBytes();
      captureAreaMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(PNG_BYTES);

      const viewer = await mountViewer("doc-zoom", BASE_PAGE, BASE_VIEWPORT);
      await viewer.drawFraction({ x: 0.05, y: 0.05, width: 0.2, height: 0.1 });
      expect(captureAreaMock).toHaveBeenCalledTimes(1);

      await viewer.drawFraction(TARGET_FRACTION);
      expect(captureAreaMock).toHaveBeenCalledTimes(1);

      // Zoom the page before the waiting area's turn starts.
      const zoomedPage: Box = {
        left: 60,
        top: 40,
        width: BASE_PAGE.width * zoom,
        height: BASE_PAGE.height * zoom,
      };
      viewer.setPageBox(zoomedPage);

      first.resolve(PNG_BYTES);
      await flushMicrotasks();

      expect(captureAreaMock).toHaveBeenCalledTimes(2);
      const captured = captureAreaMock.mock.calls[1]?.[0] as {
        x: number;
        y: number;
        width: number;
        height: number;
      };
      expect(
        Math.abs(captured.x - (zoomedPage.left + TARGET_FRACTION.x * zoomedPage.width)),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(captured.y - (zoomedPage.top + TARGET_FRACTION.y * zoomedPage.height)),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(captured.width - TARGET_FRACTION.width * zoomedPage.width),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(captured.height - TARGET_FRACTION.height * zoomedPage.height),
      ).toBeLessThanOrEqual(1);

      const citedArea = citeSelectionMock.mock.calls[1]?.[0]?.area as {
        x: number;
        y: number;
        width: number;
        height: number;
      };
      expect(citedArea.x).toBeCloseTo(TARGET_FRACTION.x, 3);
      expect(citedArea.y).toBeCloseTo(TARGET_FRACTION.y, 3);
      expect(citedArea.width).toBeCloseTo(TARGET_FRACTION.width, 3);
      expect(citedArea.height).toBeCloseTo(TARGET_FRACTION.height, 3);
    },
  );

  // protects=a waiting area follows scroll before its turn rather than keeping window coordinates (#1741); fails_when=waiting area keeps viewport coordinates instead of resolving against the page box
  test("scroll before a waiting area's turn captures the same page fraction within 1 px", async () => {
    const first = deferredBytes();
    captureAreaMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(PNG_BYTES);

    const viewer = await mountViewer("doc-scroll", BASE_PAGE, BASE_VIEWPORT);
    await viewer.drawFraction({ x: 0.05, y: 0.05, width: 0.2, height: 0.1 });
    await viewer.drawFraction(TARGET_FRACTION);

    const scrolledPage: Box = { ...BASE_PAGE, top: BASE_PAGE.top - 150 };
    viewer.setPageBox(scrolledPage);

    first.resolve(PNG_BYTES);
    await flushMicrotasks();

    expect(captureAreaMock).toHaveBeenCalledTimes(2);
    const captured = captureAreaMock.mock.calls[1]?.[0] as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    expect(
      Math.abs(captured.x - (scrolledPage.left + TARGET_FRACTION.x * scrolledPage.width)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(captured.y - (scrolledPage.top + TARGET_FRACTION.y * scrolledPage.height)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(captured.width - TARGET_FRACTION.width * scrolledPage.width),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(captured.height - TARGET_FRACTION.height * scrolledPage.height),
    ).toBeLessThanOrEqual(1);
  });

  test("zoom and scroll together before a waiting area's turn captures the same page fraction within 1 px", async () => {
    const first = deferredBytes();
    captureAreaMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(PNG_BYTES);

    const viewer = await mountViewer("doc-zoom-scroll", BASE_PAGE, BASE_VIEWPORT);
    await viewer.drawFraction({ x: 0.05, y: 0.05, width: 0.2, height: 0.1 });
    await viewer.drawFraction(TARGET_FRACTION);

    const movedPage: Box = {
      left: 30,
      top: -120,
      width: BASE_PAGE.width * 1.5,
      height: BASE_PAGE.height * 1.5,
    };
    viewer.setPageBox(movedPage);

    first.resolve(PNG_BYTES);
    await flushMicrotasks();

    expect(captureAreaMock).toHaveBeenCalledTimes(2);
    const captured = captureAreaMock.mock.calls[1]?.[0] as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    expect(
      Math.abs(captured.x - (movedPage.left + TARGET_FRACTION.x * movedPage.width)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(captured.y - (movedPage.top + TARGET_FRACTION.y * movedPage.height)),
    ).toBeLessThanOrEqual(1);
    expect(Math.abs(captured.width - TARGET_FRACTION.width * movedPage.width)).toBeLessThanOrEqual(
      1,
    );
    expect(
      Math.abs(captured.height - TARGET_FRACTION.height * movedPage.height),
    ).toBeLessThanOrEqual(1);
  });

  test("resizing the Viewer before a waiting area's turn captures the same page fraction within 1 px", async () => {
    const first = deferredBytes();
    captureAreaMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(PNG_BYTES);

    const viewer = await mountViewer("doc-resize", BASE_PAGE, BASE_VIEWPORT);
    await viewer.drawFraction({ x: 0.05, y: 0.05, width: 0.2, height: 0.1 });
    await viewer.drawFraction(TARGET_FRACTION);

    const resizedPage: Box = { left: 220, top: 80, width: 380, height: 608 };
    viewer.setSectionBox({ left: 180, top: 0, width: 460, height: 900 });
    viewer.setPageBox(resizedPage);

    first.resolve(PNG_BYTES);
    await flushMicrotasks();

    expect(captureAreaMock).toHaveBeenCalledTimes(2);
    const captured = captureAreaMock.mock.calls[1]?.[0] as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    expect(
      Math.abs(captured.x - (resizedPage.left + TARGET_FRACTION.x * resizedPage.width)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(captured.y - (resizedPage.top + TARGET_FRACTION.y * resizedPage.height)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(captured.width - TARGET_FRACTION.width * resizedPage.width),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(captured.height - TARGET_FRACTION.height * resizedPage.height),
    ).toBeLessThanOrEqual(1);
  });

  // protects=when the page box cannot be measured or has detached at a waiting area's turn, it reports viewer.area.outOfView and never captures a guess (#1741); fails_when=resolveRelativeRect captures a 0x0 or stale rectangle
  test("refuses with viewer.area.outOfView when page box collapses or detaches before turn", async () => {
    const first = deferredBytes();
    captureAreaMock.mockReturnValueOnce(first.promise);

    const viewer = await mountViewer("doc-gone", BASE_PAGE, BASE_VIEWPORT);
    await viewer.drawFraction({ x: 0.05, y: 0.05, width: 0.2, height: 0.1 });
    await viewer.drawFraction(TARGET_FRACTION);

    // Page box collapses to 0x0 before the second capture starts.
    viewer.setPageBox({ left: 0, top: 0, width: 0, height: 0 });

    first.resolve(PNG_BYTES);
    await flushMicrotasks();

    // First capture still runs (and fails outOfView if needed); second must never call captureArea.
    expect(captureAreaMock).toHaveBeenCalledTimes(1);
    const errors = reportErrorMock.mock.calls.map(([e]) => e);
    expect(errors.length).toBeGreaterThanOrEqual(1);
    const lastErr = errors.at(-1);
    expect(lastErr).toBeInstanceOf(TranslatableError);
    expect(describeError(lastErr).wording).toEqual({ key: "viewer.area.outOfView" });
  });

  test("refuses with viewer.area.outOfView when page detaches before a waiting area's turn", async () => {
    const first = deferredBytes();
    captureAreaMock.mockReturnValueOnce(first.promise);

    const viewer = await mountViewer("doc-detach", BASE_PAGE, BASE_VIEWPORT);
    await viewer.drawFraction({ x: 0.05, y: 0.05, width: 0.2, height: 0.1 });
    await viewer.drawFraction(TARGET_FRACTION);

    // Hold capture 1 in citeSelection so capture 1 finishes selectionOf before the page detaches.
    const cite1 = deferredBytes();
    citeSelectionMock.mockImplementationOnce(async () => {
      await cite1.promise;
      return {
        quote: "q1",
        pageFrom: 1,
        pageTo: 1,
        location: "p. 1",
        check: null,
        checkReason: null,
      };
    });

    first.resolve(PNG_BYTES);
    await flushMicrotasks();
    // Now capture 1 has finished selectionOf; detach the page before capture 2's turn starts.
    viewer.page.remove();
    cite1.resolve(PNG_BYTES);
    await flushMicrotasks();

    expect(captureAreaMock).toHaveBeenCalledTimes(1);
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
    const err = reportErrorMock.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(TranslatableError);
    expect(describeError(err).wording).toEqual({ key: "viewer.area.outOfView" });
  });

  // protects=each Viewer owns its own capture queue so a slow capture in one Viewer never blocks another (#1741); fails_when=AreaOverlay shares a module-level queue across all Viewers
  test("two Viewers keep independent capture queues", async () => {
    const viewerABlocked = deferredBytes();
    captureAreaMock.mockReturnValueOnce(viewerABlocked.promise).mockResolvedValueOnce(PNG_BYTES);

    const viewerA = await mountViewer("doc-a", BASE_PAGE, BASE_VIEWPORT);
    const viewerB = await mountViewer(
      "doc-b",
      { left: 700, top: 60, width: 500, height: 800 },
      BASE_VIEWPORT,
    );

    await viewerA.drawFraction({ x: 0.1, y: 0.1, width: 0.2, height: 0.1 });
    expect(captureAreaMock).toHaveBeenCalledTimes(1);

    // Viewer B must capture and deliver its chip immediately while Viewer A is still blocked.
    await viewerB.drawFraction({ x: 0.1, y: 0.2, width: 0.3, height: 0.15 });
    await flushMicrotasks();

    expect(captureAreaMock).toHaveBeenCalledTimes(2);
    expect(putQuoteInComposerMock).toHaveBeenCalledTimes(1);
    expect(putQuoteInComposerMock.mock.calls[0]?.[0]?.documentId).toBe("doc-b");

    viewerABlocked.resolve(PNG_BYTES);
    await flushMicrotasks();
    expect(putQuoteInComposerMock).toHaveBeenCalledTimes(2);
  });

  // protects=closing the Viewer tab while asks wait stops queued captures and delivers no chips after close (#1741); fails_when=mounted.current guard is removed so queued captures run and deliver chips after unmount
  test("closing the tab while asks wait runs no queued capture and delivers zero chips after close", async () => {
    const first = deferredBytes();
    captureAreaMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(PNG_BYTES);

    const viewer = await mountViewer("doc-close", BASE_PAGE, BASE_VIEWPORT);
    await viewer.drawFraction({ x: 0.05, y: 0.05, width: 0.2, height: 0.1 });
    await viewer.drawFraction(TARGET_FRACTION);
    expect(captureAreaMock).toHaveBeenCalledTimes(1);

    // Close the Viewer tab while the first capture is in flight and the second is waiting.
    await viewer.unmount();

    first.resolve(PNG_BYTES);
    await flushMicrotasks();

    expect(captureAreaMock).toHaveBeenCalledTimes(1);
    expect(putQuoteInComposerMock).not.toHaveBeenCalled();
    expect(reportErrorMock).not.toHaveBeenCalled();
  });
});
