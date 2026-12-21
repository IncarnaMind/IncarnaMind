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
  const prevCic = globalThis.cancelIdleCallback;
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
  globalThis.cancelIdleCallback = (() => {
    idleQueue.length = 0;
  }) as typeof globalThis.cancelIdleCallback;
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
      globalThis.cancelIdleCallback = prevCic;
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
    // Script-only and unknown-region (ZZ) tags fall back to Intl.Locale.maximize().
    expect(lengthUnitFor("en-Latn")).toBe("in");
    expect(lengthUnitFor("zh-Hans")).toBe("cm");
    expect(lengthUnitFor("en-ZZ")).toBe("in");
    expect(lengthUnitFor("en_ZZ")).toBe("in");
    expect(lengthUnitFor("my-ZZ")).toBe("in");
    expect(lengthUnitFor("zh-ZZ")).toBe("cm");
    expect(localeSpy).toHaveBeenCalledTimes(6);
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
    const promise = warmMindEditor({ afterPaint: false, settleMs: 0, inputQuietMs: 0 });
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
    const aborted = warmMindEditor({ afterPaint: false, settleMs: 0, inputQuietMs: 0 });
    expect(env.idleQueue).toHaveLength(1);
    markMindEditorCreated();
    await aborted;
    expect(env.idleQueue).toHaveLength(0);
  });

  test("warmMindEditor defers slices while input is pending or recent", async () => {
    const env = installDom();
    cleanup = env.restore;
    const prevNav = globalThis.navigator;
    let pendingInput = true;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        platform: prevNav?.platform ?? "MacIntel",
        userAgent: prevNav?.userAgent ?? "",
        maxTouchPoints: prevNav?.maxTouchPoints ?? 0,
        scheduling: { isInputPending: () => pendingInput },
      },
      configurable: true,
      writable: true,
    });
    const origCreate = env.doc.createElement.bind(env.doc);
    let canvasCreated = 0;
    env.doc.createElement = ((tag: string, options?: ElementCreationOptions) => {
      if (tag.toLowerCase() === "canvas") canvasCreated++;
      return origCreate(tag, options);
    }) as typeof env.doc.createElement;

    try {
      const deadline: IdleDeadline = { didTimeout: false, timeRemaining: () => 50 };
      const promise = warmMindEditor({ afterPaint: false, settleMs: 0, inputQuietMs: 40 });
      expect(env.idleQueue).toHaveLength(1);

      // While isInputPending() is true, idle turns re-queue without running slice 1 or slice 2.
      env.idleQueue.shift()?.(deadline);
      await Promise.resolve();
      expect(env.idleQueue).toHaveLength(1);
      expect(canvasCreated).toBe(0);

      // Once input is no longer pending, slice 1 runs; a keydown then defers slice 2 until quiet.
      pendingInput = false;
      env.idleQueue.shift()?.(deadline);
      await Promise.resolve();
      expect(env.idleQueue).toHaveLength(1);

      env.win.dispatchEvent(new env.win.Event("keydown"));
      env.idleQueue.shift()?.(deadline);
      await Promise.resolve();
      expect(canvasCreated).toBe(0);

      // After the quiet window elapses, the next idle turn runs the remaining slices.
      await new Promise((done) => setTimeout(done, 50));
      while (env.idleQueue.length > 0) {
        env.idleQueue.shift()?.(deadline);
        await Promise.resolve();
      }
      await promise;
      expect(canvasCreated).toBe(1);
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        value: prevNav,
        configurable: true,
        writable: true,
      });
    }
  });

  test("useNoteAskUnderFit applies ResizeObserver synchronously and coalesces MutationObserver into one rAF", async () => {
    const env = installDom();
    cleanup = env.restore;
    const mutationObservers: MutationCallback[] = [];
    const resizeObservers: ResizeObserverCallback[] = [];
    Object.defineProperty(globalThis, "MutationObserver", {
      value: class {
        constructor(cb: MutationCallback) {
          mutationObservers.push(cb);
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
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: class {
        constructor(cb: ResizeObserverCallback) {
          resizeObservers.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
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

    // ResizeObserver updates apply synchronously so width/zoom changes never lag a frame.
    const rowResize = resizeObservers[0];
    expect(rowResize).toBeDefined();
    rowResize?.([], {} as ResizeObserver);
    expect(widthReads).toBe(2);
    expect(env.rafQueue).toHaveLength(0);

    // Three rapid title mutations schedule only one rAF measurement instead of three sync passes.
    const rowObserver = mutationObservers[0];
    expect(rowObserver).toBeDefined();
    const fakeRecord = {
      type: "characterData",
      target: container,
      attributeName: null,
    } as unknown as MutationRecord;
    rowObserver?.([fakeRecord], {} as MutationObserver);
    rowObserver?.([fakeRecord], {} as MutationObserver);
    rowObserver?.([fakeRecord], {} as MutationObserver);
    expect(widthReads).toBe(2);
    expect(env.rafQueue).toHaveLength(1);

    env.rafQueue.shift()?.(16);
    expect(widthReads).toBe(3);

    await act(async () => {
      root.unmount();
    });
  });
});
