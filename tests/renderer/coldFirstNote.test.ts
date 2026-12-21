import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  markMindEditorCreated,
  resetWarmMindEditorForTests,
  warmMindEditor,
} from "../../src/renderer/src/editor/warmMindEditor";

function mountedEditor(doc: Document): Editor {
  const element = doc.createElement("div");
  doc.body.appendChild(element);
  return new Editor({
    element,
    extensions: noteExtensions({ uniqueIds: false }),
  });
}

function installDom(): {
  win: Window & typeof globalThis;
  doc: Document;
  rafQueue: FrameRequestCallback[];
  idleQueue: IdleRequestCallback[];
  restore: () => void;
} {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevRic = globalThis.requestIdleCallback;
  const prevCss = globalThis.CSS;
  const prevRO = globalThis.ResizeObserver;
  const prevMO = globalThis.MutationObserver;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevHtmlElement = globalThis.HTMLElement;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  const doc = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const win = doc.defaultView as unknown as Window & typeof globalThis;
  const fakeSelection = {
    anchorNode: null,
    anchorOffset: 0,
    focusNode: null,
    focusOffset: 0,
    rangeCount: 0,
    removeAllRanges: () => undefined,
    addRange: () => undefined,
  };
  Object.defineProperty(doc, "getSelection", {
    value: () => fakeSelection,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(win, "getSelection", {
    value: () => fakeSelection,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(win, "reportError", {
    value: (error: unknown) => {
      throw error;
    },
    configurable: true,
    writable: true,
  });
  const rafQueue: FrameRequestCallback[] = [];
  const idleQueue: IdleRequestCallback[] = [];

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: win.HTMLElement,
    configurable: true,
    writable: true,
  });
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  }) as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => undefined) as typeof globalThis.cancelAnimationFrame;
  globalThis.requestIdleCallback = ((cb: IdleRequestCallback) => {
    idleQueue.push(cb);
    return idleQueue.length;
  }) as typeof globalThis.requestIdleCallback;
  Object.defineProperty(globalThis, "getComputedStyle", {
    value: () =>
      ({
        fontStyle: "normal",
        fontWeight: "400",
        fontSize: "15px",
        fontFamily: "sans-serif",
        paddingLeft: "0px",
        paddingRight: "0px",
        display: "flex",
        visibility: "visible",
        getPropertyValue: () => "",
      }) as unknown as CSSStyleDeclaration,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    configurable: true,
    writable: true,
  });

  return {
    win,
    doc: doc as unknown as Document,
    rafQueue,
    idleQueue,
    restore: () => {
      Object.defineProperty(globalThis, "document", {
        value: prevDoc,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "window", {
        value: prevWin,
        configurable: true,
        writable: true,
      });
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
      globalThis.requestIdleCallback = prevRic;
      Object.defineProperty(globalThis, "CSS", {
        value: prevCss,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "ResizeObserver", {
        value: prevRO,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "MutationObserver", {
        value: prevMO,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "getComputedStyle", {
        value: prevGetComputedStyle,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "HTMLElement", {
        value: prevHtmlElement,
        configurable: true,
        writable: true,
      });
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    },
  };
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  resetWarmMindEditorForTests();
  vi.restoreAllMocks();
});

describe("cold first-Note fast paths (#1741)", () => {
  test("lengthUnitFor resolves explicit BCP-47 regions without invoking Intl.Locale", async () => {
    const { lengthUnitFor } = await import("../../src/shared/lengthUnits");
    const localeSpy = vi.spyOn(Intl, "Locale");
    expect(lengthUnitFor("en-US")).toBe("in");
    expect(lengthUnitFor("en_GB")).toBe("cm");
    expect(lengthUnitFor("zh-Hans-CN")).toBe("cm");
    expect(lengthUnitFor("en-LR")).toBe("in");
    expect(lengthUnitFor("my-MM")).toBe("in");
    expect(lengthUnitFor("en-US-u-hc-h12")).toBe("in");
    expect(localeSpy).not.toHaveBeenCalled();
    // Script-only tags without an explicit region still fall back to Intl.Locale.maximize().
    expect(lengthUnitFor("en-Latn")).toBe("in");
    expect(lengthUnitFor("zh-Hans")).toBe("cm");
    expect(localeSpy).toHaveBeenCalledTimes(2);
  });

  test("Numbering skips creating a 2D canvas and font-remeasure rAF until an ordered list appears", () => {
    const env = installDom();
    cleanup = env.restore;
    const origCreate = env.doc.createElement.bind(env.doc);
    let canvasCreated = 0;
    env.doc.createElement = ((tag: string, options?: ElementCreationOptions) => {
      if (tag.toLowerCase() === "canvas") canvasCreated++;
      return origCreate(tag, options);
    }) as typeof env.doc.createElement;

    const editor = mountedEditor(env.doc);
    try {
      expect(canvasCreated).toBe(0);
      expect(env.rafQueue).toHaveLength(0);
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "orderedList",
            content: [{ type: "listItem", content: [{ type: "paragraph" }] }],
          },
        ],
      });
      expect(canvasCreated).toBe(1);
      expect(env.rafQueue.length).toBeGreaterThanOrEqual(1);
    } finally {
      editor.destroy();
    }
  });

  test("citedWords does not touch CSS.highlights when nothing is underlined", async () => {
    const env = installDom();
    cleanup = env.restore;
    let highlightsReads = 0;
    Object.defineProperty(globalThis, "CSS", {
      value: {
        get highlights() {
          highlightsReads++;
          return new Map();
        },
      },
      configurable: true,
      writable: true,
    });

    const { underlineFocused } = await import("../../src/renderer/src/editor/citedWords");
    const editor = mountedEditor(env.doc);
    try {
      underlineFocused(editor.view);
      expect(highlightsReads).toBe(0);
    } finally {
      editor.destroy();
    }
  });

  test("warmMindEditor spreads warm-up across idle turns and stops if a Note opens first", async () => {
    const env = installDom();
    cleanup = env.restore;

    const warnSpy = vi.spyOn(console, "warn");
    const promise = warmMindEditor({ afterPaint: false });
    expect(env.idleQueue).toHaveLength(1);
    const deadline: IdleDeadline = { didTimeout: false, timeRemaining: () => 50 };

    // Turn 1: Y.Doc warm-up, then yields before 2D canvas warm-up.
    env.idleQueue.shift()?.(deadline);
    await Promise.resolve();
    expect(env.idleQueue).toHaveLength(1);

    // Turn 2: 2D canvas warm-up, then yields before schema warm-up.
    env.idleQueue.shift()?.(deadline);
    await Promise.resolve();
    expect(env.idleQueue).toHaveLength(1);

    // Turn 3: schema warm-up, then yields before detached Editor warm-up.
    env.idleQueue.shift()?.(deadline);
    await Promise.resolve();
    expect(env.idleQueue).toHaveLength(1);

    // Turn 4: detached Editor + linkify warm-up, leaving document.body untouched.
    env.idleQueue.shift()?.(deadline);
    await promise;
    expect(warnSpy).not.toHaveBeenCalled();
    expect(env.doc.body.childNodes.length).toBe(0);

    // Early abort when a real Note opens mid-warm-up.
    resetWarmMindEditorForTests();
    const aborted = warmMindEditor({ afterPaint: false });
    expect(env.idleQueue).toHaveLength(1);
    markMindEditorCreated();
    env.idleQueue.shift()?.(deadline);
    await aborted;
    expect(env.idleQueue).toHaveLength(0);
  });

  test("useNoteAskUnderFit coalesces rapid MutationObserver updates into one rAF pass", async () => {
    const env = installDom();
    cleanup = env.restore;
    const observers: MutationCallback[] = [];
    Object.defineProperty(globalThis, "MutationObserver", {
      value: class {
        constructor(cb: MutationCallback) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
      configurable: true,
      writable: true,
    });

    const { useNoteAskUnderFit } = await import(
      "../../src/renderer/src/components/noteAsk/noteAskUnderFit"
    );
    const container = env.doc.createElement("div");
    env.doc.body.appendChild(container);
    let widthReads = 0;

    function Host() {
      const ref = useRef<HTMLDivElement>(null);
      useNoteAskUnderFit(ref);
      return createElement("div", {
        ref: (el: HTMLDivElement | null) => {
          ref.current = el;
          if (el) {
            el.getBoundingClientRect = () => {
              widthReads++;
              return { width: 500, height: 24, top: 0, left: 0, right: 500, bottom: 24 } as DOMRect;
            };
          }
        },
      });
    }

    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(Host));
    });
    expect(widthReads).toBe(1);

    // Three rapid title mutations schedule only one rAF measurement instead of three sync passes.
    const rowObserver = observers[0];
    expect(rowObserver).toBeDefined();
    const fakeRecord = {
      type: "characterData",
      target: container,
      attributeName: null,
    } as unknown as MutationRecord;
    rowObserver?.([fakeRecord], {} as MutationObserver);
    rowObserver?.([fakeRecord], {} as MutationObserver);
    rowObserver?.([fakeRecord], {} as MutationObserver);
    expect(widthReads).toBe(1);
    expect(env.rafQueue).toHaveLength(1);

    env.rafQueue.shift()?.(16);
    expect(widthReads).toBe(2);

    await act(async () => {
      root.unmount();
    });
  });
});
