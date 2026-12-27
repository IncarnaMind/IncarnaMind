import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Document, Settings } from "../../src/core/api";
import type { ViewerTarget } from "../../src/renderer/src/store";
import type { DrawnPage } from "../../src/shared/citedPage";

const PNG = new Uint8Array([137, 80, 78, 71]);
const PAGE: DrawnPage = {
  data: PNG,
  type: "image/png",
  width: 200,
  height: 100,
  text: [
    { text: "Spring tides happen at new moon.", box: { x: 10, y: 10, width: 120, height: 14 } },
  ],
};

const listeners = new Map<string, Set<(payload: unknown) => void>>();
let readCitedPage = vi.fn<(...args: unknown[]) => Promise<DrawnPage | null>>();
let root: { render(node: unknown): void; unmount(): void } | undefined;
let container: HTMLElement;

const sampleDocument = {
  id: "doc-1",
  name: "Notes.md",
  kind: "markdown",
  path: "/tmp/Notes.md",
  contentHash: "hash-v2",
} as unknown as Document;

beforeAll(() => {
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const window = document.defaultView;
  const bridge = new Proxy(
    {
      readVersionText: async () => ({
        versionAt: "2026-01-01T00:00:00.000Z",
        pages: [
          {
            page: 1,
            kind: "section",
            label: { heading: "Tides" },
            text: "Spring tides happen at new moon.",
            anchors: null,
          },
        ],
      }),
      readCitedPage: (...args: unknown[]) => readCitedPage(...args),
      listConversations: async () => [],
      listFolders: async () => [],
      listDocuments: async () => [],
      on: (event: string, listener: (payload: unknown) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(listener);
        listeners.set(event, set);
        return () => set.delete(listener);
      },
    },
    {
      get: (target, name) =>
        name in target ? target[name as keyof typeof target] : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: (window as unknown as { ResizeObserver: unknown }).ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(name, value);
});

afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  listeners.clear();
  readCitedPage = vi.fn();
  vi.restoreAllMocks();
});

const emit = async (event: string, payload: unknown) => {
  await act(async () => {
    for (const listener of listeners.get(event) ?? []) listener(payload);
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe("CitedVersionView updates live when a cited page finishes saving", () => {
  // protects=opening a Citation before its page picture finishes saving replaces the text-only fallback live once citedPage.saved arrives, without reopening or restarting; fails_when=CitedVersionView asks once and never subscribes to citedPage.saved
  test("swaps in the page picture when citedPage.saved fires", async () => {
    const viewPath = "../../src/renderer/src/viewer/CitedVersionView.tsx";
    const { CitedVersionView } = await import(viewPath);
    const { createRoot } = await import("react-dom/client");
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({ settings: { language: "en" } as unknown as Settings } as never);
    let ready = false;
    readCitedPage.mockImplementation(async () => (ready ? PAGE : null));

    const target: ViewerTarget = {
      documentId: "doc-1",
      pageFrom: 1,
      pageTo: 1,
      quote: "Spring tides happen at new moon.",
      request: 1,
      citation: {
        contentHash: "hash-v1",
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "section", heading: "Tides" },
        check: "found",
      },
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(CitedVersionView, { document: sampleDocument, target }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="viewer-cited-text-only"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="viewer-cited-page"]')).toBeNull();

    ready = true;
    await emit("citedPage.saved", {
      documentId: "doc-1",
      contentHash: "hash-v1",
      pageFrom: 1,
      pageTo: 1,
    });
    expect(container.querySelector('[data-testid="viewer-cited-page"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="viewer-cited-text-only"]')).toBeNull();
  });
});
