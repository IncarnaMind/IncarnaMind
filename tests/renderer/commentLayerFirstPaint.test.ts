import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { COMMENT_MARK, MIND_COMMENTS_FIELD, type MindComment } from "../../src/core/api";

let root: Root | null = null;
let container: HTMLElement;
let pendingFrames: FrameRequestCallback[] = [];

beforeEach(() => {
  vi.resetModules();
  pendingFrames = [];
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  const raf = vi.fn((cb: FrameRequestCallback) => {
    pendingFrames.push(cb);
    return pendingFrames.length;
  });
  const caf = vi.fn();
  class StubResizeObserver {
    observe = vi.fn();
    disconnect = vi.fn();
    unobserve = vi.fn();
  }
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: StubResizeObserver,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    navigator: { languages: ["en-US"], platform: "MacIntel", userAgent: "node" },
    IS_REACT_ACT_ENVIRONMENT: true,
    incarnamind: bridge,
    incarnamindFiles: bridge,
  })) {
    vi.stubGlobal(name, value);
  }
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

function makeComment(id: string, text: string): MindComment {
  return {
    id,
    author: "Reviewer",
    createdAt: "2027-01-02T00:00:00.000Z",
    text,
    resolvedAt: null,
    replies: [],
  };
}

function makeFakeEditor(
  editorDom: HTMLElement,
  runs: () => { from: number; to: number; id: string }[],
  coordsByPos: Record<number, number>,
) {
  const listeners = new Map<string, Set<() => void>>();
  const coordsAtPos = vi.fn((pos: number) => {
    const top = coordsByPos[pos] ?? 100;
    return { left: 120, right: 200, top, bottom: top + 20 };
  });
  const doc = {
    descendants(cb: (node: unknown, pos: number) => void) {
      for (const run of runs()) {
        cb(
          {
            isText: true,
            nodeSize: run.to - run.from,
            marks: [{ type: { name: COMMENT_MARK }, attrs: { id: run.id } }],
          },
          run.from,
        );
      }
    },
    forEach() {},
  };
  const editor = {
    isDestroyed: false,
    state: {
      doc,
      selection: { from: 1, to: 1, empty: true },
      tr: {
        setMeta() {
          return this;
        },
      },
    },
    view: {
      dom: editorDom,
      coordsAtPos,
      dispatch() {},
    },
    on(event: string, fn: () => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
    },
    off(event: string, fn: () => void) {
      listeners.get(event)?.delete(fn);
    },
    emit(event: string) {
      for (const fn of listeners.get(event) ?? []) fn();
    },
  };
  return { editor, coordsAtPos };
}

describe("CommentLayer first-paint placement", () => {
  // protects=a newly added comment card is placed at its own line before the first paint rather than flashing at top 0px until a later frame, while unchanged-card re-renders still avoid synchronous layout reads; fails_when=CommentLayer defers card-set measurement to requestAnimationFrame
  test("a second comment card is at its own line on the first paint before any animation frame runs", async () => {
    const { CommentLayer } = await import("../../src/renderer/src/editor/CommentLayer");
    const page = document.createElement("div");
    page.className = "mind-tab-page";
    const column = document.createElement("div");
    column.className = "mind-column";
    const frame = document.createElement("div");
    frame.className = "mind-editor-frame";
    const editorDom = document.createElement("div");
    const mount = document.createElement("div");
    frame.append(editorDom, mount);
    column.append(frame);
    page.append(column);
    container.append(page);

    const frameRect = {
      left: 160,
      right: 840,
      top: 100,
      bottom: 800,
      width: 680,
      height: 700,
      x: 160,
      y: 100,
      toJSON: () => ({}),
    };
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue({
      left: 0,
      right: 1200,
      top: 0,
      bottom: 800,
      width: 1200,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(frameRect);
    vi.spyOn(mount, "getBoundingClientRect").mockReturnValue(frameRect);

    const ydoc = new Y.Doc();
    const commentsMap = ydoc.getMap<MindComment>(MIND_COMMENTS_FIELD);
    commentsMap.set("c1", makeComment("c1", "First comment"));

    let activeRuns = [{ from: 2, to: 10, id: "c1" }];
    const { editor, coordsAtPos } = makeFakeEditor(editorDom, () => activeRuns, {
      2: 140,
      25: 420,
    });

    const layerRoot = createRoot(mount);
    try {
      await act(() => {
        layerRoot.render(
          createElement(CommentLayer, {
            editor: editor as never,
            mindId: "mind-1",
            doc: ydoc,
          }),
        );
      });

      const firstCard = mount.querySelector<HTMLElement>('[data-comment-card="c1"]');
      expect(firstCard).not.toBeNull();
      expect(firstCard?.style.top).toBe("40px");
      expect(pendingFrames).toHaveLength(0);

      // Add a second comment at its own line (coords top=420, frame top=100 => top=320px).
      activeRuns = [
        { from: 2, to: 10, id: "c1" },
        { from: 25, to: 38, id: "c2" },
      ];
      await act(() => {
        commentsMap.set("c2", makeComment("c2", "Second comment"));
      });

      const secondCard = mount.querySelector<HTMLElement>('[data-comment-card="c2"]');
      expect(secondCard).not.toBeNull();
      // Placed at its own line synchronously in useLayoutEffect before any animation frame runs.
      expect(secondCard?.style.top).toBe("320px");
      expect(pendingFrames).toHaveLength(0);

      // Unrelated re-render with the same card set must not re-measure synchronously.
      const readsBefore = coordsAtPos.mock.calls.length;
      await act(() => {
        layerRoot.render(
          createElement(CommentLayer, {
            editor: editor as never,
            mindId: "mind-1",
            doc: ydoc,
            readOnly: true,
          }),
        );
      });
      expect(coordsAtPos.mock.calls.length).toBe(readsBefore);
    } finally {
      await act(() => layerRoot.unmount());
    }
  });
});
