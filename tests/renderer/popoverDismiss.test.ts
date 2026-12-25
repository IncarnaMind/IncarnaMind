/**
 * Popover dismissal contract (#4305, #4309):
 * - A press on an `Element` anchor does not count as outside.
 * - A press inside a `VirtualElement`'s `contextElement` (e.g. `editor.view.dom` for CiteSearch,
 *   FootnotePopover, MathEditor, OpinionCard, or `tableEl` for TableSizePopover) STILL counts as
 *   outside and dismisses the popover, unless the caller passed an explicit `trigger` containing
 *   the press target (as `CitationView` does for its Citation marker).
 * - Escape dismisses the popover unless IME composition is active or a dialog / later popover sits
 *   above it.
 */
import type { VirtualElement } from "@floating-ui/dom";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, test, vi } from "vitest";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
Object.assign(view, {
  reportError: () => undefined,
  getComputedStyle: () => ({ direction: "ltr", getPropertyValue: () => "" }),
  matchMedia: () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }),
});
for (const [name, value] of Object.entries({
  window: view,
  document: page,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  KeyboardEvent: view.KeyboardEvent,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  navigator: { userAgent: "node" },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}

vi.mock("@floating-ui/dom", () => ({
  autoUpdate: (_ref: unknown, _el: unknown, update: () => void) => {
    update();
    return () => undefined;
  },
  computePosition: () => Promise.resolve({ x: 10, y: 20, middlewareData: {} }),
  flip: () => ({ name: "flip", fn: () => ({}) }),
  offset: () => ({ name: "offset", fn: () => ({}) }),
  shift: () => ({ name: "shift", fn: () => ({}) }),
  size: () => ({ name: "size", fn: () => ({}) }),
}));

// linkedom elements do not implement the native Popover API or `:popover-open`.
const openNativePopovers = new WeakSet<Element>();
const origMatches = view.HTMLElement.prototype.matches;
Object.assign(view.HTMLElement.prototype, {
  showPopover(this: Element) {
    openNativePopovers.add(this);
  },
  hidePopover(this: Element) {
    openNativePopovers.delete(this);
  },
  matches(this: Element, selector: string) {
    if (selector === ":popover-open") return openNativePopovers.has(this);
    return origMatches.call(this, selector);
  },
});

const { Popover } = await import("../../src/renderer/src/editor/Popover");
const { pointerMayAsk } = await import("../../src/renderer/src/editor/pointerRest");

const rect = (): DOMRect =>
  ({
    left: 10,
    top: 10,
    right: 30,
    bottom: 30,
    width: 20,
    height: 20,
    x: 10,
    y: 10,
    toJSON: () => ({}),
  }) as DOMRect;

function press(target: Element) {
  const event = new view.Event("pointerdown", { bubbles: true });
  target.dispatchEvent(event);
}

function pressEscape(target: EventTarget, opts: { isComposing?: boolean } = {}) {
  const event = new view.Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "key", { value: "Escape" });
  Object.defineProperty(event, "isComposing", { value: opts.isComposing ?? false });
  target.dispatchEvent(event);
  return event;
}

describe("Popover outside-press and Escape dismissal (#4309)", () => {
  test("Element anchor ignores presses on itself or inside the popover, dismisses outside and on Escape", async () => {
    const container = document.createElement("div");
    const anchor = document.createElement("button");
    const outside = document.createElement("p");
    page.body.append(anchor, outside, container);
    const dismissed: string[] = [];
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(
            Popover,
            { anchor, onDismiss: (how) => dismissed.push(how) },
            createElement("span", { "data-testid": "inside" }, "inside"),
          ),
        );
      });
      const inside = container.querySelector('[data-testid="inside"]') as Element;
      press(inside);
      press(anchor);
      expect(dismissed).toEqual([]);

      press(outside);
      expect(dismissed).toEqual(["outside"]);

      pressEscape(outside, { isComposing: true });
      expect(dismissed).toEqual(["outside"]);
      expect(pointerMayAsk()).toBe(true);

      pressEscape(outside);
      expect(dismissed).toEqual(["outside", "escape"]);
      expect(pointerMayAsk()).toBe(false);
    } finally {
      await act(async () => root.unmount());
      anchor.remove();
      outside.remove();
      container.remove();
    }
  });

  test("Escape with the focus outside closes the last one opened, though an earlier one is open too (#5175)", async () => {
    const container = document.createElement("div");
    const anchor = document.createElement("button");
    const outside = document.createElement("p");
    page.body.append(anchor, outside, container);
    const dismissed: string[] = [];
    const root = createRoot(container);
    const menu = (submenu: boolean) =>
      createElement(
        Popover,
        { anchor, onDismiss: () => dismissed.push("menu") },
        submenu
          ? createElement(Popover, { anchor, onDismiss: () => dismissed.push("submenu") }, "sizes")
          : "menu",
      );
    try {
      await act(async () => root.render(menu(false)));
      await act(async () => root.render(menu(true)));
      expect(pressEscape(outside).defaultPrevented).toBe(true);
      expect(dismissed).toEqual(["submenu"]);
      await act(async () => root.render(menu(false)));
      pressEscape(outside);
      expect(dismissed).toEqual(["submenu", "menu"]);
    } finally {
      await act(async () => root.unmount());
      anchor.remove();
      outside.remove();
      container.remove();
    }
  });

  // protects=Esc closes a dialog at once while a link's address shows over it; fails_when=a label that is only shown takes the Esc meant for the dialog, as the feedback dialog's first link did
  test("one that is only shown goes on Escape and leaves the key to what it lies over", async () => {
    const container = document.createElement("div");
    const link = document.createElement("a");
    page.body.append(link, container);
    const dismissed: string[] = [];
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(
            Popover,
            { anchor: link, inert: true, onDismiss: (how) => dismissed.push(how) },
            "harbour.example",
          ),
        );
      });
      expect(pressEscape(link).defaultPrevented).toBe(false);
      expect(dismissed).toEqual(["escape"]);
    } finally {
      await act(async () => root.unmount());
      link.remove();
      container.remove();
    }
  });

  test("VirtualElement with contextElement (e.g. editor.view.dom) STILL dismisses when clicking inside contextElement", async () => {
    const editorDom = document.createElement("div");
    const paragraph = document.createElement("p");
    editorDom.append(paragraph);
    const container = document.createElement("div");
    page.body.append(editorDom, container);
    const virtualAnchor: VirtualElement = {
      contextElement: editorDom,
      getBoundingClientRect: rect,
    };
    const dismissed: string[] = [];
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(
            Popover,
            { anchor: virtualAnchor, onDismiss: (how) => dismissed.push(how) },
            createElement("span", null, "cite-search"),
          ),
        );
      });

      // Clicking a paragraph inside editor.view.dom must dismiss CiteSearch / Footnote / Math / Table popovers.
      press(paragraph);
      expect(dismissed).toEqual(["outside"]);

      pressEscape(paragraph);
      expect(dismissed).toEqual(["outside", "escape"]);
    } finally {
      await act(async () => root.unmount());
      editorDom.remove();
      container.remove();
    }
  });

  test("VirtualElement with explicit trigger ignores presses on trigger, but dismisses elsewhere in contextElement", async () => {
    const editorDom = document.createElement("div");
    const paragraph = document.createElement("p");
    const marker = document.createElement("button");
    paragraph.append(marker);
    editorDom.append(paragraph);
    const container = document.createElement("div");
    page.body.append(editorDom, container);
    const virtualAnchor: VirtualElement = {
      contextElement: marker,
      getBoundingClientRect: rect,
    };
    const dismissed: string[] = [];
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(
            Popover,
            { anchor: virtualAnchor, trigger: marker, onDismiss: (how) => dismissed.push(how) },
            createElement("span", null, "citation-card"),
          ),
        );
      });

      press(marker);
      expect(dismissed).toEqual([]);

      press(paragraph);
      expect(dismissed).toEqual(["outside"]);
    } finally {
      await act(async () => root.unmount());
      editorDom.remove();
      container.remove();
    }
  });

  test("later popover and open dialog block outside-press and Escape on an earlier popover", async () => {
    const anchor1 = document.createElement("button");
    const anchor2 = document.createElement("button");
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    const dialogButton = document.createElement("button");
    dialog.append(dialogButton);
    const container = document.createElement("div");
    page.body.append(anchor1, anchor2, dialog, container);
    const dismissed1: string[] = [];
    const dismissed2: string[] = [];
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(
            "div",
            null,
            createElement(
              Popover,
              { anchor: anchor1, onDismiss: (how) => dismissed1.push(how) },
              createElement("span", { "data-testid": "first" }, "first"),
            ),
            createElement(
              Popover,
              { anchor: anchor2, onDismiss: (how) => dismissed2.push(how) },
              createElement("span", { "data-testid": "second" }, "second"),
            ),
          ),
        );
      });
      const second = container.querySelector('[data-testid="second"]') as Element;
      press(second);
      pressEscape(second);
      expect(dismissed1).toEqual([]);
      expect(dismissed2).toEqual(["escape"]);

      dismissed2.length = 0;
      press(dialogButton);
      pressEscape(dialogButton);
      expect(dismissed1).toEqual([]);
      expect(dismissed2).toEqual([]);
    } finally {
      await act(async () => root.unmount());
      anchor1.remove();
      anchor2.remove();
      dialog.remove();
      container.remove();
    }
  });
});
