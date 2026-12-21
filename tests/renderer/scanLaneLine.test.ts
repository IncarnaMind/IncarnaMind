import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document, Settings } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { documentOf } from "../helpers/storeDocuments";

let root: Root | null = null;
let container: HTMLElement;
let SidebarStatus: ComponentType;
let useAppStore: typeof import("../../src/renderer/src/store").useAppStore;

beforeEach(async () => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) =>
        name in each
          ? (each as Record<string, unknown>)[name as string]
          : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
  const sidebarPath = "../../src/renderer/src/components/SidebarStatus.tsx";
  const sidebar: { SidebarStatus: ComponentType } = await import(sidebarPath);
  SidebarStatus = sidebar.SidebarStatus;
  ({ useAppStore } = await import("../../src/renderer/src/store"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const scan = { pages: 4, read: 1, of: "scanned-pages" as const };

/** A mixed PDF stored while its scanned pages are read (#3289), its Passages being embedded. */
const usable = (waiting: boolean): Document =>
  documentOf("mixed", { status: "embedding", scan, stillReading: { pages: [3, 4], waiting } });
const waitingScan = documentOf("scan", { status: "queued", scan: { ...scan, read: 0 } });

async function lineFor(language: "en" | "zh-CN", documents: Document[]) {
  useAppStore.setState({
    settings: { language, device: {} } as unknown as Settings,
    documents,
  } as never);
  await act(() => root?.render(createElement(SidebarStatus)));
  // A line that is only progress shows once it has lasted 300 ms.
  await act(() => vi.advanceTimersByTimeAsync(300));
  return container.querySelector('[data-testid="processing-status"]')?.getAttribute("title");
}

// protects=the sidebar's scan line counts a Document usable while its scanned pages are read as reading while they are read, and as waiting while they wait for the lane (#2080); fails_when=its pages count as waiting while they are read; no_claim=the line's words, unchanged.
describe.each(["en", "zh-CN"] as const)("the scan line (%s)", (language) => {
  test("counts a usable PDF's pages as read while they are read", async () => {
    expect(await lineFor(language, [usable(false), waitingScan])).toBe(
      translate(language, "status.scansWaiting.one", { waiting: 1 }),
    );
  });

  test("counts them as waiting while they wait their turn", async () => {
    expect(await lineFor(language, [usable(true), waitingScan])).toBe(
      translate(language, "status.processing.other", { count: 2 }),
    );
  });
});

// protects=a Document whose file went missing before it was read leaves the sidebar's reading line, as the core's own count of Documents still being read does; fails_when=the sidebar says "Reading 2 Documents…" for good after both files were deleted or moved while they waited.
describe.each(["en", "zh-CN"] as const)("a file gone before it was read (%s)", (language) => {
  test("isn't counted as being read", async () => {
    const gone = documentOf("gone", { kind: "markdown", status: "queued", fileStatus: "missing" });
    const moved = documentOf("moved", {
      kind: "markdown",
      status: "queued",
      fileStatus: "missing",
    });
    const reading = documentOf("reading", { kind: "markdown", status: "extracting" });
    expect(await lineFor(language, [gone, moved])).toBeUndefined();
    expect(await lineFor(language, [gone, moved, reading])).toBe(
      translate(language, "status.processing.one"),
    );
  });
});
