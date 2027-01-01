import type { DragEvent } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { LiveDragState } from "../../src/renderer/src/dragWatch";
import type { ObjectRef } from "../../src/renderer/src/objects";

vi.mock("../../src/renderer/src/motion", () => ({
  exitToward: () => undefined,
  exit: () => undefined,
}));

interface FakeElement {
  children: unknown[];
  removed: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  className: string;
  textContent: string;
  append(child: unknown): void;
  remove(): void;
  querySelector(): null;
  setAttribute(): void;
}

const bodyChildren: FakeElement[] = [];

function fakeElement(): FakeElement {
  const el: FakeElement = {
    children: [],
    removed: false,
    dataset: {},
    style: {},
    className: "",
    textContent: "",
    append(child) {
      el.children.push(child);
    },
    remove() {
      el.removed = true;
      const idx = bodyChildren.indexOf(el);
      if (idx >= 0) bodyChildren.splice(idx, 1);
    },
    querySelector: () => null,
    setAttribute() {},
  };
  return el;
}

let dragDrop: typeof import("../../src/renderer/src/dragDrop");
let dragWatch: typeof import("../../src/renderer/src/dragWatch");

beforeAll(async () => {
  Object.assign(globalThis, {
    document: {
      createElement: fakeElement,
      body: {
        append(el: FakeElement) {
          bodyChildren.push(el);
        },
      },
    },
    SVGElement: class {},
    window: {
      addEventListener() {},
      removeEventListener() {},
    },
    requestAnimationFrame: (fn: () => void) => {
      fn();
      return 1;
    },
  });
  dragDrop = await import("../../src/renderer/src/dragDrop");
  dragWatch = await import("../../src/renderer/src/dragWatch");
});

beforeEach(() => {
  bodyChildren.length = 0;
  dragDrop.endDrag();
});

afterEach(() => {
  dragDrop.endDrag();
});

function startObjectDrag(refs: readonly ObjectRef[], name: string) {
  const makeDragSource = dragDrop.useDragSource;
  const source = makeDragSource(() => ({ refs, name }));
  const event = {
    clientX: 20,
    clientY: 30,
    currentTarget: fakeElement(),
    preventDefault() {},
    dataTransfer: {
      setData() {},
      setDragImage() {},
      effectAllowed: "none",
    },
  } as unknown as DragEvent<HTMLElement>;
  source.onDragStart(event);
}

describe("watchDraggedObjects", () => {
  // protects=deleting a tab, Note, Document, or Folder in another window mid-drag ends the active drag and removes its floating drag-picture; fails_when=drag-picture or drag source state stays stuck after the dragged item disappears
  test("ends the drag and clears drag-picture when the dragged tab disappears from layout", () => {
    let state: LiveDragState = {
      layout: {
        groups: [{ tabs: [{ id: "tab-drag" }, { id: "tab-keep" }] }],
      },
      minds: [],
      documents: [],
      library: null,
      linkedFolders: [],
    };
    const listeners = new Set<() => void>();
    const stop = dragWatch.watchDraggedObjects(
      () => state,
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    );
    try {
      startObjectDrag([{ kind: "tab", id: "tab-drag" }], "Dragged tab");
      expect(dragDrop.useDragState.getState().source?.refs).toEqual([
        { kind: "tab", id: "tab-drag" },
      ]);
      expect(bodyChildren.some((el) => el.dataset.testid === "drag-picture")).toBe(true);

      // Removing an unrelated tab leaves the active drag intact.
      state = { ...state, layout: { groups: [{ tabs: [{ id: "tab-drag" }] }] } };
      for (const listener of listeners) listener();
      expect(dragDrop.useDragState.getState().source).not.toBeNull();
      expect(bodyChildren.some((el) => el.dataset.testid === "drag-picture")).toBe(true);

      // Removing the dragged tab ends the drag and removes drag-picture immediately.
      state = { ...state, layout: { groups: [{ tabs: [] }] } };
      for (const listener of listeners) listener();
      expect(dragDrop.useDragState.getState().source).toBeNull();
      expect(bodyChildren.some((el) => el.dataset.testid === "drag-picture")).toBe(false);
    } finally {
      stop();
    }
  });

  test("ends the drag when a dragged Mind or Folder is deleted", () => {
    let state: LiveDragState = {
      layout: null,
      minds: [{ id: "m1" }],
      documents: [],
      library: { groups: [{ id: "f1" }] },
      linkedFolders: [],
    };
    const listeners = new Set<() => void>();
    const stop = dragWatch.watchDraggedObjects(
      () => state,
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    );
    try {
      startObjectDrag([{ kind: "mind", id: "m1" }], "Dragged Note");
      expect(dragDrop.useDragState.getState().source).not.toBeNull();
      state = { ...state, minds: [] };
      for (const listener of listeners) listener();
      expect(dragDrop.useDragState.getState().source).toBeNull();
      expect(bodyChildren.some((el) => el.dataset.testid === "drag-picture")).toBe(false);

      startObjectDrag([{ kind: "folder", id: "f1" }], "Dragged Folder");
      expect(dragDrop.useDragState.getState().source).not.toBeNull();
      state = { ...state, library: { groups: [] } };
      for (const listener of listeners) listener();
      expect(dragDrop.useDragState.getState().source).toBeNull();
      expect(bodyChildren.some((el) => el.dataset.testid === "drag-picture")).toBe(false);
    } finally {
      stop();
    }
  });
});
