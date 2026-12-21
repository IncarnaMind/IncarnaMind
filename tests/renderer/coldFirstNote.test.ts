import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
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
  restore: () => void;
} {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevCss = globalThis.CSS;
  const prevRO = globalThis.ResizeObserver;
  const prevHtmlElement = globalThis.HTMLElement;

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

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  globalThis.requestAnimationFrame = (() => 1) as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => undefined) as typeof globalThis.cancelAnimationFrame;
  Object.defineProperty(globalThis, "HTMLElement", {
    value: win.HTMLElement,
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
      Object.defineProperty(globalThis, "HTMLElement", {
        value: prevHtmlElement,
        configurable: true,
        writable: true,
      });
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
  test("lengthUnitFor resolves explicit BCP-47 regions without Intl.Locale and matches main on ZZ and BU", async () => {
    const { lengthUnitFor } = await import("../../src/shared/lengthUnits");
    const localeSpy = vi.spyOn(Intl, "Locale");
    expect(lengthUnitFor("en-US")).toBe("in");
    expect(lengthUnitFor("en_GB")).toBe("cm");
    expect(lengthUnitFor("zh-Hans-CN")).toBe("cm");
    expect(lengthUnitFor("en-LR")).toBe("in");
    expect(lengthUnitFor("my-MM")).toBe("in");
    expect(lengthUnitFor("en-US-u-hc-h12")).toBe("in");
    expect(lengthUnitFor("BU")).toBe("cm");
    expect(localeSpy).not.toHaveBeenCalled();

    // Script-only, unknown-region (ZZ), and withdrawn Burma (BU) tags fall back to Intl.Locale.maximize().
    expect(lengthUnitFor("en-Latn")).toBe("in");
    expect(lengthUnitFor("zh-Hans")).toBe("cm");
    expect(lengthUnitFor("en-ZZ")).toBe("in");
    expect(lengthUnitFor("en_ZZ")).toBe("in");
    expect(lengthUnitFor("my-ZZ")).toBe("in");
    expect(lengthUnitFor("zh-ZZ")).toBe("cm");
    expect(lengthUnitFor("en-BU")).toBe("in");
    expect(lengthUnitFor("my-BU")).toBe("in");
    expect(localeSpy).toHaveBeenCalledTimes(8);

    // Repeated calls hit the per-tag cache without invoking Intl.Locale again.
    expect(lengthUnitFor("en-BU")).toBe("in");
    expect(lengthUnitFor("en-Latn")).toBe("in");
    expect(localeSpy).toHaveBeenCalledTimes(8);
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
});
