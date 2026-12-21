import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

function mountedEditor(doc: Document): Editor {
  const element = doc.createElement("div");
  doc.body.appendChild(element);
  return new Editor({
    element,
    extensions: noteExtensions({ uniqueIds: false }),
  });
}

function installDom(): {
  doc: Document;
  rafQueue: FrameRequestCallback[];
  restore: () => void;
} {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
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
    doc: doc as unknown as Document,
    rafQueue,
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

  test("useNoteAskUnderFit fits synchronously when a label changes and skips no-op mutations", async () => {
    const env = installDom();
    cleanup = env.restore;
    const mutationObservers: MutationCallback[] = [];
    const resizeObservers: ResizeObserverCallback[] = [];
    const fontListeners: Array<() => void> = [];
    Object.defineProperty(env.doc, "fonts", {
      value: {
        addEventListener: (_event: string, cb: () => void) => fontListeners.push(cb),
        removeEventListener: () => undefined,
      },
      configurable: true,
    });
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
    const rowHolder: { current: HTMLDivElement | null } = { current: null };
    const rectOf = (width: number) =>
      ({ width, height: 24, top: 0, left: 0, right: width, bottom: 24 }) as DOMRect;
    const attachTextWidth = (el: HTMLElement | null, charPx = 8) => {
      if (!el) return;
      Object.defineProperty(el, "scrollWidth", {
        get: () => (el.textContent?.length ?? 0) * charPx,
        configurable: true,
      });
      el.getBoundingClientRect = () => rectOf((el.textContent?.length ?? 0) * charPx);
    };

    function Host() {
      const ref = useRef<HTMLDivElement>(null);
      useNoteAskUnderFit(ref);
      return createElement(
        "div",
        {
          ref: (el: HTMLDivElement | null) => {
            ref.current = el;
            rowHolder.current = el;
            if (el) {
              el.getBoundingClientRect = () => {
                widthReads++;
                return rectOf(260);
              };
            }
          },
        },
        createElement(
          "div",
          { className: "note-ask-input-about" },
          createElement(
            "span",
            {
              "data-testid": "note-ask-note-chip",
              ref: (el: HTMLElement | null) => {
                if (!el) return;
                el.getBoundingClientRect = () => rectOf((el.textContent?.length ?? 0) * 8 + 20);
              },
            },
            createElement(
              "span",
              {
                className: "truncate",
                ref: (el: HTMLElement | null) => attachTextWidth(el),
              },
              "Note A",
            ),
          ),
        ),
        createElement(
          "span",
          { className: "note-ask-agent", "data-agent-id": "claude-code" },
          createElement(
            "span",
            {
              className: "note-ask-model-name",
              ref: (el: HTMLElement | null) => attachTextWidth(el),
            },
            "Claude Code",
          ),
        ),
      );
    }

    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(Host));
    });
    expect(widthReads).toBe(1);
    expect(rowHolder.current?.dataset.fit).toBe("full");

    // ResizeObserver updates apply synchronously so width/zoom changes never lag a frame.
    const rowResize = resizeObservers[0];
    expect(rowResize).toBeDefined();
    rowResize?.([], {} as ResizeObserver);
    expect(widthReads).toBe(2);
    expect(env.rafQueue).toHaveLength(0);

    // Unrelated mutations where no label text or observed attribute changed skip recomputation.
    const rowObserver = mutationObservers[0];
    expect(rowObserver).toBeDefined();
    const fakeRecord = {
      type: "childList",
      target: container,
      attributeName: null,
    } as unknown as MutationRecord;
    rowObserver?.([fakeRecord], {} as MutationObserver);
    expect(widthReads).toBe(2);
    expect(env.rafQueue).toHaveLength(0);

    // Right after a label changes, the row's fit is updated synchronously without waiting a frame.
    const nameEl = rowHolder.current?.querySelector('[data-testid="note-ask-note-chip"] .truncate');
    expect(nameEl).not.toBeNull();
    if (nameEl) nameEl.textContent = "A longer Note title";
    rowObserver?.([fakeRecord], {} as MutationObserver);
    expect(widthReads).toBe(3);
    expect(rowHolder.current?.dataset.fit).toBe("agent-mark");
    expect(env.rafQueue).toHaveLength(0);

    // Language/theme observer on documentElement also fits synchronously.
    const rootObserver = mutationObservers[1];
    expect(rootObserver).toBeDefined();
    rootObserver?.([], {} as MutationObserver);
    expect(widthReads).toBe(4);
    expect(env.rafQueue).toHaveLength(0);

    // Webfont loadingdone still coalesces onto one animation frame.
    expect(fontListeners).toHaveLength(1);
    fontListeners[0]?.();
    fontListeners[0]?.();
    expect(widthReads).toBe(4);
    expect(env.rafQueue).toHaveLength(1);
    env.rafQueue.shift()?.(16);
    expect(widthReads).toBe(5);

    await act(async () => {
      root.unmount();
    });
  });
});
