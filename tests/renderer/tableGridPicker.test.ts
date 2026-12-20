import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { stubEditorDom } from "../helpers/editorDom";

vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: string) => key,
}));

vi.mock("@floating-ui/dom", () => ({
  autoUpdate: () => () => undefined,
  computePosition: async () => ({ x: 0, y: 0 }),
  flip: () => ({}),
  offset: () => ({}),
  shift: () => ({}),
}));

stubEditorDom();
const { TableGridPicker } = await import("../../src/renderer/src/editor/TableGridPicker");
const { TableKeys } = await import("../../src/renderer/src/editor/tableCommands");

function mountPicker() {
  stubEditorDom();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("HTMLInputElement", window.HTMLInputElement);
  vi.stubGlobal("HTMLTextAreaElement", window.HTMLTextAreaElement);
  Object.assign(document, {
    getSelection: () => ({
      rangeCount: 0,
      anchorNode: null,
      anchorOffset: 0,
      focusNode: null,
      focusOffset: 0,
      isCollapsed: true,
      removeAllRanges() {},
      addRange() {},
      collapse() {},
      extend() {},
      setBaseAndExtent() {},
    }),
  });

  let active: Element | null = document.body;
  Object.defineProperty(document, "activeElement", {
    configurable: true,
    get: () => (active?.isConnected ? active : document.body),
  });
  const proto = window.HTMLElement.prototype as HTMLElement;
  const origFocus = proto.focus;
  proto.focus = function (this: HTMLElement) {
    if (active === this) return;
    const prev = active;
    active = this;
    prev?.dispatchEvent(new window.Event("blur"));
    this.dispatchEvent(new window.Event("focus"));
  };

  const frames = new Map<number, () => void>();
  let nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });

  const ydoc = new Y.Doc();
  const mount = document.createElement("div");
  const host = document.createElement("div");
  document.body.appendChild(mount);
  document.body.appendChild(host);

  const editor = new Editor({
    element: mount,
    extensions: [
      ...noteExtensions(),
      TableKeys,
      Collaboration.configure({ document: ydoc, field: MIND_CONTENT_FIELD }),
    ],
  });
  editor.view.coordsAtPos = () => ({ left: 10, right: 11, top: 10, bottom: 26 });

  const root = createRoot(host);
  act(() => {
    root.render(createElement(TableGridPicker, { editor }));
  });
  editor.view.dom.focus();
  act(() => {
    editor.storage.tableKeys.openGridPicker?.();
  });

  const flushFrames = () => {
    for (const [id, cb] of [...frames.entries()]) {
      frames.delete(id);
      cb();
    }
  };

  const dispose = () => {
    proto.focus = origFocus;
    act(() => root.unmount());
    editor.destroy();
    ydoc.destroy();
  };

  return { editor, frames, flushFrames, dispose };
}

describe("TableGridPicker focus handoff (#1741)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // protects=confirming a table cell cancels the opening focusEdge rAF before React unmounts the picker, so focus stays on the editor for an immediate Cmd+Z instead of being stolen back to the closing button and lost on unmount (#1741); fails_when=the pending opening rAF runs after confirm and pulls focus off editor.view.dom
  test("confirming a cell cancels the pending opening rAF so focus stays on the editor", () => {
    const { editor, frames, flushFrames, dispose } = mountPicker();
    try {
      const cell = document.querySelector<HTMLButtonElement>('[data-testid="table-grid-cell-4-2"]');
      expect(cell).not.toBeNull();
      expect(frames.size).toBeGreaterThan(0);

      let focusedAfterFrame: Element | null = null;
      editor.view.dom.addEventListener(
        "focus",
        () => {
          flushFrames();
          focusedAfterFrame = document.activeElement;
        },
        { once: true },
      );

      act(() => {
        cell?.click();
      });

      expect(focusedAfterFrame).toBe(editor.view.dom);
      expect(document.activeElement).toBe(editor.view.dom);
    } finally {
      dispose();
    }
  });

  // protects=cancelling the table picker via Escape cancels the opening focusEdge rAF before giving focus back, so focus stays on the editor (#1741); fails_when=the pending opening rAF fires after Escape and steals focus onto the unmounting cell
  test("Escape cancels the pending opening rAF so focus stays on the editor", () => {
    const { editor, frames, flushFrames, dispose } = mountPicker();
    try {
      expect(frames.size).toBeGreaterThan(0);

      let focusedAfterFrame: Element | null = null;
      editor.view.dom.addEventListener(
        "focus",
        () => {
          flushFrames();
          focusedAfterFrame = document.activeElement;
        },
        { once: true },
      );

      act(() => {
        window.dispatchEvent(
          Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
            key: "Escape",
            isComposing: false,
          }),
        );
      });

      expect(focusedAfterFrame).toBe(editor.view.dom);
      expect(document.activeElement).toBe(editor.view.dom);
    } finally {
      dispose();
    }
  });
});
