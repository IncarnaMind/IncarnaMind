/**
 * Typing in a slide's text box and leaving with Esc must keep the edit's undo line and any error
 * notice from a refused edit (#3813): Esc closes the text box itself and must not also reach
 * `useEscapeToDismiss`, and `useEscapeToDismiss` must never dismiss a notice that mounted after
 * Esc was pressed.
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DeckEdit, Document } from "../../src/core/api";
import { drawPptx, type SlideDrawing } from "../../src/core/documents/formats/pptxDrawing";
import type { ShapeEdit } from "../../src/core/exports/pptxPatch/shapeEdit";
import type { DeckGesture } from "../../src/renderer/src/viewer/slides/deckEditing";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

const DECK_BYTES = pptxOf({
  slides: [
    {
      shapes: [
        sp({
          id: 3,
          spPr: xfrm(952500, 952500, 3810000, 952500),
          body: txBody(para("Revenue grew 4 per cent, checked.")),
        }),
        sp({
          id: 4,
          spPr: xfrm(952500, 2286000, 3810000, 952500),
          body: txBody(para("Second shape")),
        }),
      ].join(""),
    },
  ],
});

async function makeSlide(): Promise<SlideDrawing> {
  const deck = await drawPptx(DECK_BYTES);
  const slide = deck.slides[0];
  if (!slide || "failed" in slide) throw new Error("Slide not drawn.");
  return slide;
}

const SLIDE = await makeSlide();

let root: Root | null = null;
let container: HTMLElement;
let active: HTMLElement | null = null;
let deckCounter = 0;

interface FakeBridge {
  editDeck: ReturnType<typeof vi.fn>;
  undoDeckEdit: ReturnType<typeof vi.fn>;
  redoDeckEdit: ReturnType<typeof vi.fn>;
  closeDeckSitting: ReturnType<typeof vi.fn>;
  deckChangeWaiting: ReturnType<typeof vi.fn>;
  keptDeckStates: ReturnType<typeof vi.fn>;
}

let bridge: FakeBridge;

// `src/renderer/src/core.ts` reads `window.incarnamind` once at import, so keep one stable proxy
// delegating to whichever `bridge` the current test installed.
const stableBridge = new Proxy({ on: () => () => undefined } as Record<string, unknown>, {
  get: (target, name) => {
    if (name in target) return target[name as string];
    if (bridge && name in bridge) {
      return (...args: unknown[]) =>
        (bridge[name as keyof FakeBridge] as (...a: unknown[]) => unknown)(...args);
    }
    return String(name).startsWith("list")
      ? () => Promise.resolve([])
      : () => Promise.resolve(undefined);
  },
});

function savedResult(documentId: string, step: number): DeckEdit {
  return {
    kind: "saved",
    sittingId: `sitting-${documentId}`,
    stepId: `step-${step}`,
    documentId,
    bytes: DECK_BYTES,
    contentHash: `hash-${step}`,
    saved: {
      kind: "file",
      name: "Harbour plan.pptx",
      keptId: step === 1 ? "kept-1" : null,
      letGo: [],
    },
    slides: { changed: 1, kept: 0 },
  };
}

function setupDom() {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  active = null;
  Object.defineProperty(document, "activeElement", {
    configurable: true,
    get: () => active ?? document.body,
  });

  const makeFocusEvent = (type: string, bubbles: boolean, relatedTarget: HTMLElement | null) =>
    Object.assign(new window.Event(type, { bubbles }), { relatedTarget });

  // In a browser, calling element.blur() fires focusout (which React maps to onBlur) synchronously.
  const proto = window.HTMLElement.prototype;
  proto.focus = function focus(this: HTMLElement) {
    if (active === this) return;
    const prev = active;
    active = this;
    if (prev) {
      prev.dispatchEvent(makeFocusEvent("focusout", true, this));
      prev.dispatchEvent(makeFocusEvent("blur", false, this));
    }
    this.dispatchEvent(makeFocusEvent("focusin", true, prev));
    this.dispatchEvent(makeFocusEvent("focus", false, prev));
  };
  proto.blur = function blur(this: HTMLElement) {
    if (active === this) active = document.body;
    this.dispatchEvent(makeFocusEvent("focusout", true, null));
    this.dispatchEvent(makeFocusEvent("blur", false, null));
  };
  Object.assign(window.HTMLInputElement.prototype, { select: () => undefined });
  proto.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 960,
      bottom: 540,
      width: 960,
      height: 540,
      toJSON: () => ({}),
    }) as DOMRect;
  Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 100 });
  Object.defineProperty(proto, "offsetHeight", { configurable: true, get: () => 100 });

  const rawQuery = document.querySelector.bind(document);
  const rawQueryAll = document.querySelectorAll.bind(document);
  document.querySelector = (selector: string) =>
    selector.includes(":popover-open") || selector.includes(":modal")
      ? rawQuery("dialog[open]")
      : rawQuery(selector);
  document.querySelectorAll = (selector: string) =>
    selector.includes(":popover-open") || selector.includes(":modal")
      ? rawQueryAll("dialog[open]")
      : rawQueryAll(selector);

  const getSelection = () => ({
    isCollapsed: true,
    anchorNode: null,
    removeAllRanges: () => undefined,
    addRange: () => undefined,
    selectAllChildren: () => undefined,
    collapseToEnd: () => undefined,
  });
  Object.assign(document, {
    getSelection,
    caretRangeFromPoint: () => null,
  });
  Object.assign(window, {
    getSelection,
    getComputedStyle: () => ({ paddingTop: "0px", paddingBottom: "0px" }),
    matchMedia: () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    reportError: () => undefined,
  });

  let step = 0;
  bridge = {
    editDeck: vi.fn((arg: { documentId: string }) =>
      Promise.resolve(savedResult(arg.documentId, ++step)),
    ),
    undoDeckEdit: vi.fn((sittingId: string) =>
      Promise.resolve(savedResult(sittingId.replace("sitting-", ""), ++step)),
    ),
    redoDeckEdit: vi.fn((sittingId: string) =>
      Promise.resolve(savedResult(sittingId.replace("sitting-", ""), ++step)),
    ),
    closeDeckSitting: vi.fn(() => Promise.resolve(undefined)),
    deckChangeWaiting: vi.fn(() => Promise.resolve(null)),
    keptDeckStates: vi.fn(() => Promise.resolve({ sitting: null, first: null })),
  };
  Object.assign(window, { incarnamind: stableBridge, incarnamindFiles: stableBridge });

  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    Event: window.Event,
    getComputedStyle: window.getComputedStyle,
    localStorage: { getItem: () => null, setItem: () => undefined },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(name, value);
  }
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
}

beforeEach(() => {
  setupDom();
});

afterEach(async () => {
  const { useUndo } = await import("../../src/renderer/src/undo");
  const { useNotices } = await import("../../src/renderer/src/notices");
  await act(async () => {
    root?.unmount();
  });
  root = null;
  useUndo.setState({
    done: [],
    undone: [],
    aside: [],
    line: null,
    running: null,
    making: 0,
    places: [],
  });
  useNotices.setState({ errors: [], confirmation: null });
  vi.unstubAllGlobals();
});

async function mountHarness() {
  const { editCommands } = await import("../../src/renderer/src/commands/edit");
  const { commands } = await import("../../src/renderer/src/commands/registry");
  for (const command of editCommands) {
    if (!commands.get(command.id)) commands.register(command);
  }
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { useEscapeToDismiss } = await import("../../src/renderer/src/escapeDismiss");
  const { useDeckEditing } = await import("../../src/renderer/src/viewer/slides/deckEditing");
  const slideEditorPath = "../../src/renderer/src/viewer/slides/SlideEditor.tsx";
  const { SlideEditor } = (await import(slideEditorPath)) as {
    SlideEditor: ComponentType<{
      slide: SlideDrawing;
      width: number;
      height: number;
      images: ReadonlyMap<string, string | null>;
      ranges: null;
      onEdit: (edits: ShapeEdit[], what: DeckGesture, leaving?: boolean) => Promise<boolean>;
    }>;
  };
  const { UndoLine } = await import("../../src/renderer/src/components/UndoLine");
  const { ErrorNotices } = await import("../../src/renderer/src/components/ErrorNotices");
  const { useNotices } = await import("../../src/renderer/src/notices");
  const { useUndo } = await import("../../src/renderer/src/undo");

  const doc: Document = {
    id: `deck-${++deckCounter}`,
    name: "Harbour plan.pptx",
    kind: "pptx",
    contentHash: "v1",
    fileStatus: "available",
  } as unknown as Document;

  useAppStore.setState({
    settings: { language: "en", motion: "off", user: { personId: "person" } },
    reportError: (error: unknown) => useNotices.getState().showError(error),
    documents: [doc],
  } as never);

  function Harness() {
    useEscapeToDismiss();
    const editing = useDeckEditing(doc, null);
    return createElement(
      Fragment,
      null,
      createElement(SlideEditor, {
        slide: SLIDE,
        width: 960,
        height: 540,
        images: new Map(),
        ranges: null,
        onEdit: editing.edit,
      }),
      createElement(UndoLine),
      createElement(ErrorNotices),
    );
  }

  await act(async () => {
    root?.render(createElement(Harness));
  });
  return { doc, useUndo, useNotices };
}

function keydown(key: string): Event {
  return Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
    key,
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  });
}

async function openFirstShapeTextAndAppend(text: string): Promise<HTMLElement> {
  const editor = container.querySelector<HTMLElement>('[data-testid="viewer-slide-editor"]');
  if (!editor) throw new Error("No slide editor.");
  await act(async () => {
    editor.focus();
    editor.dispatchEvent(keydown("Enter"));
  });
  await act(async () => {
    editor.dispatchEvent(keydown("Enter"));
  });
  const box = container.querySelector<HTMLElement>('[data-testid="viewer-slide-text-editor"]');
  if (!box) throw new Error("Text editor did not open.");
  const run = box.querySelector<HTMLElement>("[data-run]");
  if (!run) throw new Error("No text run.");
  run.textContent = `${run.textContent ?? ""}${text}`;
  return box;
}

const undoLineText = () =>
  (container.querySelector('[data-testid="undo-line"]')?.textContent ?? "").replaceAll(
    "\u00A0",
    " ",
  );

/** Runs microtasks (like a fast IPC reply + React commit) before pending setTimeout(0) callbacks. */
async function flushBeforeMacrotask(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

async function flushMacrotasks(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("deck text editing and the undo line (#3813)", () => {
  // protects=typing and leaving with Esc keeps the undo line even when core.editDeck resolves and commits UndoLine before setTimeout(0) fires (#3813); fails_when=un-prevented Esc in EditableTextBody reaches useEscapeToDismiss and wipes the new undo line; no_claim=Electron IPC scheduling.
  test("type then Esc keeps the undo line when the write resolves before setTimeout(0) (10 runs)", async () => {
    let failures = 0;
    for (let run = 0; run < 10; run++) {
      await act(async () => {
        root?.unmount();
      });
      vi.unstubAllGlobals();
      setupDom();
      const { useUndo, useNotices } = await mountHarness();
      await act(async () => {
        useUndo.setState({ done: [], undone: [], aside: [], line: null, running: null, making: 0 });
        useNotices.setState({ errors: [], confirmation: null });
      });

      const box = await openFirstShapeTextAndAppend(" Rising");
      // Fire real Esc keydown; fast editDeck IPC resolves and commits UndoLine before setTimeout(0).
      await act(async () => {
        box.dispatchEvent(keydown("Escape"));
      });
      await flushBeforeMacrotask();
      await flushMacrotasks();
      expect(bridge.editDeck).toHaveBeenCalledTimes(1);
      expect(useUndo.getState().done).toHaveLength(1);

      if (!undoLineText().includes("Changed the text on slide 1")) failures++;
    }
    expect(failures).toBe(0);
  });

  // protects=a refused text edit committed by Esc keeps its ErrorNotice even when the refusal arrives before setTimeout(0) (#3813); fails_when=the same Esc reaches useEscapeToDismiss and immediately dismisses the ErrorNotice; no_claim=pptxPatch refusal rules.
  test("refused text edit then Esc keeps the error notice when refusal arrives before setTimeout(0) (10 runs)", async () => {
    let failures = 0;
    for (let run = 0; run < 10; run++) {
      await act(async () => {
        root?.unmount();
      });
      vi.unstubAllGlobals();
      setupDom();
      const { useUndo, useNotices } = await mountHarness();
      await act(async () => {
        useUndo.setState({ done: [], undone: [], aside: [], line: null, running: null, making: 0 });
        useNotices.setState({ errors: [], confirmation: null });
      });
      // Seed an earlier undo line, matching deckHandEditing.spec.ts:910 (nudge then refused text edit).
      await act(async () => {
        useUndo.getState().push({
          said: () => "Moved a shape on slide 1 · saved in “Harbour plan.pptx”",
          undo: async () => undefined,
          redo: async () => undefined,
        });
      });
      bridge.editDeck.mockRejectedValueOnce(
        new Error("That part of the deck can’t be edited here."),
      );

      const box = await openFirstShapeTextAndAppend(" Second point");
      await act(async () => {
        box.dispatchEvent(keydown("Escape"));
      });
      await flushBeforeMacrotask();
      await flushMacrotasks();
      expect(bridge.editDeck).toHaveBeenCalledTimes(1);

      const errorShown = container.querySelector('[data-testid="error-notice"]') !== null;
      if (!errorShown) failures++;
    }
    expect(failures).toBe(0);
  });

  // protects=leaving a slide text box with Esc closes only the text box and leaves an earlier notice on screen (docs/agents/interaction.md rule 7); fails_when=Esc leaks to useEscapeToDismiss and dismisses the older notice while the text write is still in flight; no_claim=other overlays.
  test("type then Esc leaves an earlier error notice on screen while the write is still in flight", async () => {
    const { useNotices } = await mountHarness();
    let releaseEdit: ((value: DeckEdit) => void) | null = null;
    bridge.editDeck.mockImplementationOnce(
      () =>
        new Promise<DeckEdit>((resolve) => {
          releaseEdit = resolve;
        }),
    );
    try {
      await act(async () => {
        useNotices.getState().showError(new Error("Earlier problem."));
      });
      expect(container.querySelector('[data-testid="error-notice"]')).not.toBeNull();

      const box = await openFirstShapeTextAndAppend(" Rising");
      await act(async () => {
        box.dispatchEvent(keydown("Escape"));
      });
      await flushMacrotasks();

      // Esc left typing; the earlier error notice must still be visible.
      expect(container.querySelector('[data-testid="viewer-slide-text-editor"]')).toBeNull();
      expect(container.querySelector('[data-testid="error-notice"]')).not.toBeNull();

      await act(async () => {
        releaseEdit?.(savedResult(`deck-${deckCounter}`, 1));
        releaseEdit = null;
      });
      await flushBeforeMacrotask();
      expect(undoLineText()).toContain("Changed the text on slide 1");
    } finally {
      if (releaseEdit) {
        await act(async () => {
          releaseEdit?.(savedResult(`deck-${deckCounter}`, 1));
        });
      }
    }
  });

  // protects=typing then clicking away commits the text edit and shows its undo line; fails_when=blurring the text box drops the edit or its undo line; no_claim=pointer hit testing.
  test("type then click away shows the undo line", async () => {
    await mountHarness();
    const box = await openFirstShapeTextAndAppend(" Rising");
    await act(async () => {
      box.blur();
    });
    await flushMacrotasks();
    expect(undoLineText()).toContain("Changed the text on slide 1");
  });

  // protects=typing, leaving with Esc, and pressing Tab moves to the next shape while keeping the text edit's undo line; fails_when=Esc clears the undo line or Tab fails to select the next shape; no_claim=CSS frame layout.
  test("type then Esc then Tab to the next shape moves selection and keeps the undo line", async () => {
    await mountHarness();
    const box = await openFirstShapeTextAndAppend(" Rising");
    await act(async () => {
      box.dispatchEvent(keydown("Escape"));
    });
    await flushBeforeMacrotask();
    await flushMacrotasks();

    const editor = container.querySelector<HTMLElement>('[data-testid="viewer-slide-editor"]');
    expect(document.activeElement).toBe(editor);
    const beforeTop = container.querySelector<HTMLElement>('[data-testid="viewer-slide-selection"]')
      ?.style.top;
    await act(async () => {
      editor?.dispatchEvent(keydown("Tab"));
    });
    const afterTop = container.querySelector<HTMLElement>('[data-testid="viewer-slide-selection"]')
      ?.style.top;
    expect(afterTop).not.toBe(beforeTop);
    expect(undoLineText()).toContain("Changed the text on slide 1");
  });

  // protects=type, undo, and redo transition the undo line cleanly from the change to Undid and back; fails_when=typing loses its undo line or redo does not restore it; no_claim=file bytes on disk.
  test("type, undo, redo updates the undo line at each step", async () => {
    const { useUndo } = await mountHarness();
    const box = await openFirstShapeTextAndAppend(" Rising");
    await act(async () => {
      box.dispatchEvent(keydown("Escape"));
    });
    await flushBeforeMacrotask();
    await flushMacrotasks();
    const firstLine = undoLineText();
    expect(firstLine).toBe("Changed the text on slide 1 · saved in “Harbour plan.pptx” · Undo");

    await act(async () => {
      await useUndo.getState().undo();
    });
    expect(undoLineText()).toBe(
      "Undid: Changed the text on slide 1 · saved in “Harbour plan.pptx” · Redo",
    );

    await act(async () => {
      await useUndo.getState().redo();
    });
    expect(undoLineText()).toBe(firstLine);
  });

  // protects=two quick text edits in a row both land in order and leave the second edit's undo line shown; fails_when=either Esc wipes the undo line or drops the second step; no_claim=slide redraw timing.
  test("two quick edits in a row keep the undo line for the latest edit and both undo steps", async () => {
    const { useUndo } = await mountHarness();
    const first = await openFirstShapeTextAndAppend(" Rising");
    await act(async () => {
      first.dispatchEvent(keydown("Escape"));
    });
    await flushBeforeMacrotask();

    const second = await openFirstShapeTextAndAppend(" fast");
    await act(async () => {
      second.dispatchEvent(keydown("Escape"));
    });
    await flushBeforeMacrotask();
    await flushMacrotasks();

    expect(bridge.editDeck).toHaveBeenCalledTimes(2);
    expect(useUndo.getState().done).toHaveLength(2);
    expect(undoLineText()).toContain("Changed the text on slide 1");
  });

  // protects=Esc with nothing being typed still dismisses the newest notice one at a time as today (docs/agents/interaction.md rule 7, #3813); fails_when=tightening Escape handling breaks normal Esc-to-dismiss of UndoLine or ErrorNotice; no_claim=native dialog close.
  test("Esc with nothing being typed still dismisses the newest notice one at a time", async () => {
    const { useNotices } = await mountHarness();
    await act(async () => {
      useNotices.getState().showError(new Error("Older notice."));
    });
    const box = await openFirstShapeTextAndAppend(" Rising");
    // 1st Esc: leaves typing (keeps selected shape, undo line, and older notice).
    await act(async () => {
      box.dispatchEvent(keydown("Escape"));
    });
    await flushBeforeMacrotask();
    await flushMacrotasks();
    expect(container.querySelector('[data-testid="viewer-slide-selection"]')).not.toBeNull();
    expect(undoLineText()).toContain("Changed the text on slide 1");
    expect(container.querySelector('[data-testid="error-notice"]')).not.toBeNull();

    // 2nd Esc on SlideEditor: deselects the shape, still leaves notices on screen.
    const editor = container.querySelector<HTMLElement>('[data-testid="viewer-slide-editor"]');
    await act(async () => {
      editor?.dispatchEvent(keydown("Escape"));
    });
    await flushMacrotasks();
    expect(container.querySelector('[data-testid="viewer-slide-selection"]')).toBeNull();
    expect(undoLineText()).toContain("Changed the text on slide 1");
    expect(container.querySelector('[data-testid="error-notice"]')).not.toBeNull();

    // 3rd Esc with nothing being typed or selected: dismisses the newest notice (undo line).
    await act(async () => {
      editor?.dispatchEvent(keydown("Escape"));
    });
    await flushMacrotasks();
    expect(undoLineText()).toBe("");
    expect(container.querySelector('[data-testid="error-notice"]')).not.toBeNull();

    // 4th Esc with nothing being typed: dismisses the remaining error notice.
    await act(async () => {
      document.body.dispatchEvent(keydown("Escape"));
    });
    await flushMacrotasks();
    expect(container.querySelector('[data-testid="error-notice"]')).toBeNull();
  });

  // protects=another field that commits on blur (InlineName) keeps its own Esc so pressing Esc there cancels without committing and leaves notices and undo lines on screen (#3813); fails_when=Esc leaks from InlineName to useEscapeToDismiss; no_claim=Tiptap NodeView fields.
  test("Esc in another commit-on-blur field (InlineName) keeps the key and leaves notices on screen", async () => {
    const { editCommands } = await import("../../src/renderer/src/commands/edit");
    const { commands } = await import("../../src/renderer/src/commands/registry");
    for (const command of editCommands) {
      if (!commands.get(command.id)) commands.register(command);
    }
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useEscapeToDismiss } = await import("../../src/renderer/src/escapeDismiss");
    const { UndoLine } = await import("../../src/renderer/src/components/UndoLine");
    const { ErrorNotices } = await import("../../src/renderer/src/components/ErrorNotices");
    const { InlineName } = await import("../../src/renderer/src/components/InlineName");
    const { useNotices } = await import("../../src/renderer/src/notices");
    const { useUndo } = await import("../../src/renderer/src/undo");

    useAppStore.setState({
      settings: { language: "en", motion: "off", user: { personId: "person" } },
      reportError: (error: unknown) => useNotices.getState().showError(error),
    } as never);

    const onCommit = vi.fn();
    const onCancel = vi.fn();
    function FieldHarness() {
      useEscapeToDismiss();
      return createElement(
        Fragment,
        null,
        createElement(InlineName, {
          value: "Harbour plan",
          label: "Rename Harbour plan",
          testId: "inline-name-field",
          onCommit,
          onCancel,
        }),
        createElement(UndoLine),
        createElement(ErrorNotices),
      );
    }

    await act(async () => {
      root?.render(createElement(FieldHarness));
      useUndo.getState().push({
        said: () => "Moved a shape on slide 1",
        undo: async () => undefined,
        redo: async () => undefined,
      });
      useNotices.getState().showError(new Error("Existing problem."));
    });

    const input = container.querySelector<HTMLInputElement>('[data-testid="inline-name-field"]');
    if (!input) throw new Error("InlineName input not rendered.");
    await act(async () => {
      input.dispatchEvent(keydown("Escape"));
    });
    await flushMacrotasks();

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(undoLineText()).toContain("Moved a shape on slide 1");
    expect(container.querySelector('[data-testid="error-notice"]')).not.toBeNull();
  });
});
