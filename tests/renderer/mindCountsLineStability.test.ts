/**
 * Page-menu count line stability (#1741):
 *
 * On a long Note (such as a 304-page Word contract), `useCounts` finishes across 8 ms idle slices
 * after the ⋯ page menu has already opened. `MindCountsLine` must reserve its single-line
 * `<p class="page-menu-counts">` node from the first render and fill it in place when counting
 * finishes, so menu items below (such as Look › Plain note) never shift under the pointer mid-click.
 */
import type { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

interface FakeBlock {
  type: { name: string };
  attrs: Record<string, unknown>;
  marks: readonly { type: { name: string } }[];
  nodeSize: number;
  isBlock: boolean;
  isText: boolean;
  isLeaf: boolean;
  isTextblock: boolean;
  text: string;
}

function makeFakeEditor(paragraphs: readonly string[]): Editor {
  const blocks: FakeBlock[] = paragraphs.map((text) => ({
    type: { name: "paragraph" },
    attrs: {},
    marks: [],
    nodeSize: text.length + 2,
    isBlock: true,
    isText: false,
    isLeaf: false,
    isTextblock: true,
    text,
  }));
  const doc = {
    childCount: blocks.length,
    child: (i: number) => blocks[i],
    forEach: (fn: (block: FakeBlock, offset: number, index: number) => void) => {
      let offset = 0;
      blocks.forEach((block, index) => {
        fn(block, offset, index);
        offset += block.nodeSize;
      });
    },
    nodesBetween: (
      from: number,
      to: number,
      fn: (node: FakeBlock, pos: number) => boolean | undefined,
    ) => {
      let offset = 0;
      for (const block of blocks) {
        const end = offset + block.nodeSize;
        if (end > from && offset < to) {
          fn(block, offset);
          fn(
            {
              ...block,
              isBlock: false,
              isText: true,
              isLeaf: true,
              isTextblock: false,
            },
            offset + 1,
          );
        }
        offset = end;
      }
    },
  };
  return {
    isDestroyed: false,
    state: {
      doc,
      selection: { from: 1, to: 1, empty: true },
    },
    on: () => undefined,
    off: () => undefined,
  } as unknown as Editor;
}

describe("MindCountsLine menu stability (#1741)", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  let idleCallbacks: Map<number, () => void>;
  let nextIdleId: number;
  let nowSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    const doc = new DOMParser().parseFromString(
      "<!doctype html><html><body><div id='root'></div></body></html>",
      "text/html",
    );
    const win = doc.defaultView;
    const bridge = new Proxy(
      { on: () => () => undefined },
      {
        get: (each, name) =>
          name in each ? each[name as keyof typeof each] : async () => undefined,
      },
    );
    Object.defineProperty(win, "incarnamind", { value: bridge, configurable: true });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("HTMLElement", win.HTMLElement);
    vi.stubGlobal("Element", win.Element);
    vi.stubGlobal("Node", win.Node);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    idleCallbacks = new Map();
    nextIdleId = 1;
    const scheduleIdle = (cb: () => void) => {
      const id = nextIdleId++;
      idleCallbacks.set(id, cb);
      return id;
    };
    const cancelIdle = (id: number) => {
      idleCallbacks.delete(id);
    };
    vi.stubGlobal("requestIdleCallback", scheduleIdle);
    vi.stubGlobal("cancelIdleCallback", cancelIdle);
    Object.defineProperty(win, "requestIdleCallback", {
      value: scheduleIdle,
      configurable: true,
    });
    Object.defineProperty(win, "cancelIdleCallback", {
      value: cancelIdle,
      configurable: true,
    });

    container = doc.getElementById("root") as HTMLElement;
  });

  afterEach(async () => {
    nowSpy?.mockRestore();
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.unstubAllGlobals();
  });

  test("reserves its paragraph node before an async idle count finishes and fills it in place", async () => {
    // Advance the clock past the 8 ms slice after the first block so `useCounts` defers to idle.
    let fakeNow = 0;
    nowSpy = vi.spyOn(performance, "now").mockImplementation(() => {
      fakeNow += 5;
      return fakeNow;
    });

    const { MindCountsLine } = await import("../../src/renderer/src/editor/WordCount");
    const editor = makeFakeEditor([
      "Clause one governs payment.",
      "Clause two governs delivery.",
      "Clause three governs renewal.",
    ]);

    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(MindCountsLine, { editor }));
    });

    const placeholder = container.querySelector("p.page-menu-counts");
    expect(placeholder).not.toBeNull();
    expect(placeholder?.getAttribute("aria-hidden")).toBe("true");
    expect(placeholder?.getAttribute("data-testid")).toBeNull();
    expect(placeholder?.textContent).toBe("\u00a0");
    expect(idleCallbacks.size).toBe(1);

    // Let the remaining slices complete synchronously once the idle callback fires.
    nowSpy.mockReturnValue(100);
    await act(async () => {
      const pending = [...idleCallbacks.values()];
      idleCallbacks.clear();
      for (const cb of pending) cb();
    });

    const filled = container.querySelector("p.page-menu-counts");
    expect(filled).toBe(placeholder);
    expect(filled?.getAttribute("aria-hidden")).toBeNull();
    expect(filled?.getAttribute("data-testid")).toBe("page-counts");
    expect(filled?.textContent).toContain("12");
  });
});
