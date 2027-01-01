/**
 * Keeps keyboard focus off `document.body` across four UI transitions:
 * 1. Renaming a version in `VersionTopBar` (Enter / Escape returns focus to `version-bar-rename`).
 * 2. Activating `redo-action` / `undo-action` in `UndoLine` (focus follows to the replacement
 *    action button or falls back to the page when the line disappears).
 * 3. Stepping through `NotesExportDialog` stages (form -> running -> saved keeps focus on the
 *    new stage's action button so Ctrl+K or Tab never sees focus on `document.body`).
 * 4. Hiding or clearing an `.applied-line` widget inside `mind-editor` while focused (returns
 *    focus to the editor instead of dropping it to `document.body`).
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCK_ID_ATTRIBUTE, type ItemVersion, type SavedNotesExport } from "../../src/core/api";
import { AppliedEditLine, setAppliedLine } from "../../src/renderer/src/editor/appliedEditLine";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
let activeEl: Element = dom.defaultView.document.body;
Object.defineProperty(dom.defaultView.document, "activeElement", {
  configurable: true,
  get: () => (activeEl.isConnected ? activeEl : dom.defaultView.document.body),
});
const htmlProto = dom.defaultView.HTMLElement.prototype as unknown as {
  focus: () => void;
  showModal?: () => void;
  close?: () => void;
  checkVisibility?: () => boolean;
  select?: () => void;
};
htmlProto.focus = function focus(this: HTMLElement) {
  if (!this.isConnected) return;
  const prev = activeEl;
  activeEl = this;
  if (prev !== this) {
    this.dispatchEvent(new dom.defaultView.Event("focusin", { bubbles: true }));
  }
};
htmlProto.showModal = function showModal(this: HTMLElement) {
  this.setAttribute("open", "");
};
htmlProto.close = function close(this: HTMLElement) {
  this.removeAttribute("open");
};
htmlProto.checkVisibility = function checkVisibility(this: HTMLElement) {
  return this.isConnected && !this.hasAttribute("hidden");
};
htmlProto.select = () => {};
const fakeSelection = () => ({
  rangeCount: 0,
  anchorNode: null,
  focusNode: null,
  removeAllRanges() {},
  addRange() {},
  collapse() {},
  setBaseAndExtent() {},
});
(dom.defaultView.document as unknown as { getSelection: () => unknown }).getSelection =
  fakeSelection;
(dom.defaultView as unknown as { getSelection: () => unknown }).getSelection = fakeSelection;

class PolyKeyboardEvent extends dom.defaultView.Event {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly isComposing = false;
  constructor(type: string, init: KeyboardEventInit = {}) {
    super(type, init);
    this.key = init.key ?? "";
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.metaKey = Boolean(init.metaKey);
    this.altKey = Boolean(init.altKey);
  }
}

Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom.defaultView.document,
  Node: dom.defaultView.Node,
  Element: dom.defaultView.Element,
  HTMLElement: dom.defaultView.HTMLElement,
  HTMLDialogElement: dom.defaultView.HTMLElement,
  HTMLButtonElement: dom.defaultView.HTMLButtonElement,
  HTMLInputElement: dom.defaultView.HTMLInputElement,
  HTMLTextAreaElement: dom.defaultView.HTMLTextAreaElement,
  SVGElement: dom.defaultView.SVGElement,
  DocumentFragment: dom.defaultView.DocumentFragment,
  KeyboardEvent: PolyKeyboardEvent,
  MouseEvent: dom.defaultView.MouseEvent,
  FocusEvent: dom.defaultView.FocusEvent,
  Event: dom.defaultView.Event,
  getComputedStyle: () => ({ paddingBottom: "0px" }),
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  MutationObserver: class {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  },
  IS_REACT_ACT_ENVIRONMENT: true,
});

const exportNotesMock = vi.fn<() => Promise<SavedNotesExport>>();
const renameVersionMock = vi.fn(async () => ({
  id: "v-1",
  name: "Draft 2",
  createdAt: "2027-01-01T00:00:00.000Z",
  actor: "user",
  canRename: true,
  canCompare: true,
  canPutBack: true,
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => {},
    notesExportFolderName: vi.fn(async () => "Notes 2027-01-01"),
    exportNotes: exportNotesMock,
    stopNotesExport: vi.fn(async () => {}),
    renameItemVersion: renameVersionMock,
    getOutputSettings: vi.fn(async () => ({ location: "/tmp/out", custom: false })),
  },
  files: { showSavedFile: vi.fn(async () => {}), logError: vi.fn() },
  wasAskedError: () => false,
}));

(dom.defaultView as unknown as { reportError: () => void }).reportError = () => {};
(dom.defaultView as unknown as { matchMedia: () => unknown }).matchMedia = () => ({
  matches: true,
  addEventListener() {},
  removeEventListener() {},
});
vi.mock("../../src/renderer/src/commands/keymap", () => ({
  shortcutLabel: () => "Ctrl+Z",
  pressesShortcut: () => false,
}));

const { VersionTopBar } = await import("../../src/renderer/src/components/versions/VersionTopBar");
const { UndoLine } = await import("../../src/renderer/src/components/UndoLine");
const { useUndo } = await import("../../src/renderer/src/undo");
const { NotesExportDialog } = await import("../../src/renderer/src/components/NotesExportDialog");
const { useNotesExport } = await import("../../src/renderer/src/notesExport");

describe("keyboard focus never drops to body across version rename, undo/redo, export stages, and applied-line removal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    exportNotesMock.mockReset();
    renameVersionMock.mockClear();
    useUndo.setState({ done: [], undone: [], line: null, running: null, making: 0, aside: [] });
    useNotesExport.setState({ asked: null });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  // protects=renaming a version in VersionTopBar via Enter or Escape returns focus to version-bar-rename; fails_when=InlineName unmounts on commit/cancel leaving focus on document.body
  it("returns focus to version-bar-rename after Enter or Escape in VersionTopBar", async () => {
    const version: ItemVersion = {
      id: "v-1",
      name: "Draft 1",
      createdAt: "2027-01-01T00:00:00.000Z",
      actor: "user",
      canRename: true,
      canCompare: true,
      canPutBack: true,
    } as unknown as ItemVersion;

    await act(async () => {
      root.render(
        createElement(VersionTopBar, {
          target: { kind: "mind", id: "mind-1" },
          version,
          numbered: false,
          totalVersions: 2,
          comparing: false,
          onToggleCompare: () => {},
          onBack: () => {},
        }),
      );
    });

    const renameBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="version-bar-rename"]',
    );
    if (!renameBtn) throw new Error("Missing rename button.");
    await act(async () => {
      renameBtn.click();
    });

    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="version-bar-rename-input"]',
    );
    if (!input) throw new Error("Missing rename input.");
    input.focus();
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    const afterEscape = container.querySelector<HTMLButtonElement>(
      '[data-testid="version-bar-rename"]',
    );
    expect(document.activeElement).toBe(afterEscape);

    if (!afterEscape) throw new Error("Missing rename button after Escape.");
    await act(async () => {
      afterEscape.click();
    });
    const input2 = container.querySelector<HTMLInputElement>(
      '[data-testid="version-bar-rename-input"]',
    );
    if (!input2) throw new Error("Missing second rename input.");
    input2.focus();
    await act(async () => {
      input2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const afterEnter = container.querySelector<HTMLButtonElement>(
      '[data-testid="version-bar-rename"]',
    );
    expect(document.activeElement).toBe(afterEnter);
  });

  // protects=activating redo-action in UndoLine moves focus to the replacement undo-action button instead of dropping to document.body; fails_when=key={line.id} unmounts the focused redo-action without moving focus
  it("moves focus to undo-action when redo-action is activated in UndoLine", async () => {
    const step = {
      said: () => "Style changed",
      undo: async () => {},
      redo: async () => {},
    };
    useUndo.getState().push(step);
    await useUndo.getState().undo(step);

    await act(async () => {
      root.render(createElement(UndoLine));
    });

    const redoBtn = container.querySelector<HTMLButtonElement>('[data-testid="redo-action"]');
    if (!redoBtn) throw new Error("Missing redo button.");
    redoBtn.focus();
    expect(document.activeElement).toBe(redoBtn);

    await act(async () => {
      redoBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const undoBtn = container.querySelector<HTMLButtonElement>('[data-testid="undo-action"]');
    expect(undoBtn).not.toBeNull();
    expect(document.activeElement).toBe(undoBtn);
  });

  // protects=NotesExportDialog moves focus to notes-export-stop while exporting and notes-export-close when finished; fails_when=unmounting the previous stage button drops focus to document.body
  it("keeps focus inside NotesExportDialog when transitioning from form to running to saved", async () => {
    let finishExport: ((saved: SavedNotesExport) => void) | null = null;
    exportNotesMock.mockImplementationOnce(
      () =>
        new Promise<SavedNotesExport>((resolve) => {
          finishExport = resolve;
        }),
    );

    useNotesExport.setState({ asked: { mindIds: ["m-1"], folderId: null } });
    await act(async () => {
      root.render(createElement(NotesExportDialog));
    });

    const startBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="notes-export-start"]',
    );
    if (!startBtn) throw new Error("Missing start button.");
    startBtn.focus();
    const form = startBtn.closest("form");
    if (!form) throw new Error("Missing export form.");

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    const stopBtn = container.querySelector<HTMLButtonElement>('[data-testid="notes-export-stop"]');
    expect(stopBtn).not.toBeNull();
    expect(document.activeElement).toBe(stopBtn);

    await act(async () => {
      finishExport?.({
        status: "saved",
        file: { name: "Notes 2027-01-01", path: "/tmp/out/Notes 2027-01-01", folder: "/tmp/out" },
        written: 1,
        failures: [],
        stopped: false,
      } as unknown as SavedNotesExport);
      await Promise.resolve();
    });

    const closeBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="notes-export-close"]',
    );
    expect(closeBtn).not.toBeNull();
    expect(document.activeElement).toBe(closeBtn);
  });

  // protects=clearing an applied-line widget inside mind-editor while its Undo button has focus returns focus to the editor instead of body; fails_when=ProseMirror removes the focused widget decoration without refocusing view.dom
  it("returns focus to mind-editor when a focused applied-line widget is cleared", () => {
    const editor = new Editor({
      injectCSS: false,
      extensions: [...noteExtensions(), AppliedEditLine],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { [BLOCK_ID_ATTRIBUTE]: "b-1" },
            content: [{ type: "text", text: "Updated paragraph." }],
          },
        ],
      },
    });
    document.body.appendChild(editor.view.dom);
    try {
      setAppliedLine(editor, {
        kind: "applied",
        blockId: "b-1",
        blocks: { paragraphs: 1, tables: 0, added: true },
        reason: null,
        language: "en",
      });

      const undoBtn = editor.view.dom.querySelector<HTMLButtonElement>(
        'button[data-applied-action="undo"]',
      );
      if (!undoBtn) throw new Error("Missing applied-undo button.");
      undoBtn.focus();
      expect(document.activeElement).toBe(undoBtn);

      setAppliedLine(editor, null);
      expect(document.activeElement).toBe(editor.view.dom);
    } finally {
      editor.view.dom.remove();
      editor.destroy();
    }
  });
});
