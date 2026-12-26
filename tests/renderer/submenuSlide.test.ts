import { DOMParser } from "linkedom";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { isSlidingTo } from "../../src/renderer/src/components/submenuSlide";

/** A submenu to the right of its item, with its near edge at x = 300 from y = 100 to y = 220. */
const box = { left: 300, right: 500, top: 100, bottom: 220 };
const apex = { x: 120, y: 114 };

describe("The way from a submenu's item to the submenu", () => {
  test("takes in the rows a diagonal slide to a lower choice crosses", () => {
    expect(isSlidingTo({ x: 200, y: 150 }, apex, box)).toBe(true);
    expect(isSlidingTo({ x: 280, y: 190 }, apex, box)).toBe(true);
  });

  test("ends where the pointer leaves it: straight down the menu, or up and away", () => {
    expect(isSlidingTo({ x: 122, y: 180 }, apex, box)).toBe(false);
    expect(isSlidingTo({ x: 200, y: 20 }, apex, box)).toBe(false);
    expect(isSlidingTo({ x: 280, y: 260 }, apex, box)).toBe(false);
  });

  test("allows a hand's wobble just behind where it started and at the submenu's top or bottom edge", () => {
    expect(isSlidingTo({ x: 116, y: 115 }, apex, box)).toBe(true);
    // Sliding toward the first item (flush with box.top = 100) with a slight upward wobble.
    expect(isSlidingTo({ x: 200, y: 103 }, { x: 120, y: 106 }, box)).toBe(true);
    expect(isSlidingTo({ x: 290, y: 95 }, { x: 120, y: 106 }, box)).toBe(true);
  });

  test("works the same toward a submenu that opened on the left", () => {
    const left = { left: 0, right: 100, top: 100, bottom: 220 };
    expect(isSlidingTo({ x: 180, y: 160 }, { x: 260, y: 114 }, left)).toBe(true);
    expect(isSlidingTo({ x: 262, y: 200 }, { x: 260, y: 114 }, left)).toBe(false);
  });
});

function setupDom() {
  const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const view = page.defaultView;
  const origQuery = page.querySelector.bind(page);
  Object.defineProperty(page, "querySelector", {
    configurable: true,
    value: (selector: string) => (selector.includes(":modal") ? null : origQuery(selector)),
  });
  Object.assign(view, {
    innerWidth: 1440,
    innerHeight: 900,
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
  return { page, view };
}

type Rect = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};
const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

function wirePopover(
  view: ReturnType<typeof setupDom>["view"],
  el: HTMLElement,
  siblings: () => HTMLElement[],
  state: { open: Set<HTMLElement>; hovered: Set<HTMLElement> },
) {
  const original = el.matches.bind(el);
  Object.defineProperty(el, "matches", {
    configurable: true,
    value: (selector: string) => {
      if (selector === ":popover-open") return state.open.has(el);
      if (selector === ":hover") return state.hovered.has(el);
      return original(selector);
    },
  });
  const dispatchToggle = (newState: "open" | "closed") => {
    const ev = new view.Event("beforetoggle", { bubbles: false });
    Object.defineProperty(ev, "newState", { value: newState });
    el.dispatchEvent(ev);
  };
  Object.assign(el, {
    showPopover: () => {
      for (const other of siblings()) {
        if (other !== el && state.open.has(other)) {
          state.open.delete(other);
          const ev = new view.Event("beforetoggle", { bubbles: false });
          Object.defineProperty(ev, "newState", { value: "closed" });
          other.dispatchEvent(ev);
        }
      }
      if (!state.open.has(el)) {
        dispatchToggle("open");
        state.open.add(el);
      }
    },
    hidePopover: () => {
      if (state.open.has(el)) {
        dispatchToggle("closed");
        state.open.delete(el);
      }
    },
  });
}

describe("usePopoverMenu + useSubmenu pointer travel", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function mountMenu() {
    vi.useFakeTimers();
    const { page, view } = setupDom();
    const { usePopoverMenu, useSubmenu } = await import(
      "../../src/renderer/src/components/usePopoverMenu"
    );
    const state = { open: new Set<HTMLElement>(), hovered: new Set<HTMLElement>() };
    let addRow: (() => void) | null = null;

    function Harness() {
      const menu = usePopoverMenu({ focus: "first" });
      const more = useSubmenu();
      const style = useSubmenu();
      const [extra, setExtra] = useState(false);
      addRow = () => setExtra(true);
      return createElement(
        "div",
        null,
        createElement("button", { type: "button", ...menu.buttonProps, "data-testid": "trigger" }),
        createElement(
          "div",
          { ...menu.menuProps, role: "menu", "data-testid": "parent-menu" },
          extra &&
            createElement(
              "button",
              { type: "button", role: "menuitem", "data-testid": "arrived-row" },
              "Arrived",
            ),
          createElement(
            "button",
            { type: "button", role: "menuitem", "data-testid": "first-row" },
            "First",
          ),
          createElement(
            "button",
            { type: "button", ...more.itemProps, "data-testid": "more-trigger" },
            "More",
          ),
          createElement("div", { "data-testid": "separator" }),
          createElement(
            "button",
            { type: "button", role: "menuitem", "data-testid": "move-row" },
            "Move to",
          ),
          createElement(
            "button",
            { type: "button", ...style.itemProps, "data-testid": "style-trigger" },
            "Style",
          ),
        ),
        createElement(
          "div",
          { ...more.menuProps, role: "menu", "data-testid": "more-submenu" },
          createElement(
            "button",
            { type: "button", role: "menuitem", "data-testid": "more-item" },
            "Cite again",
          ),
        ),
        createElement(
          "div",
          { ...style.menuProps, role: "menu", "data-testid": "style-submenu" },
          createElement(
            "button",
            { type: "button", role: "menuitem", "data-testid": "style-item" },
            "Mono",
          ),
        ),
      );
    }

    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(Harness));
    });

    const parent = container.querySelector('[data-testid="parent-menu"]') as HTMLElement;
    const moreTrigger = container.querySelector(
      '[data-testid="more-trigger"]',
    ) as HTMLButtonElement;
    const styleTrigger = container.querySelector(
      '[data-testid="style-trigger"]',
    ) as HTMLButtonElement;
    const moveRow = container.querySelector('[data-testid="move-row"]') as HTMLButtonElement;
    const separator = container.querySelector('[data-testid="separator"]') as HTMLElement;
    const moreSub = container.querySelector('[data-testid="more-submenu"]') as HTMLElement;
    const styleSub = container.querySelector('[data-testid="style-submenu"]') as HTMLElement;

    Object.defineProperty(moreTrigger, "popoverTargetElement", { value: moreSub });
    Object.defineProperty(styleTrigger, "popoverTargetElement", { value: styleSub });
    for (const el of [parent, moreSub, styleSub]) {
      wirePopover(view, el, () => (el === parent ? [] : [moreSub, styleSub]), state);
    }
    for (const el of [moveRow, styleTrigger, moreTrigger]) {
      const orig = el.matches.bind(el);
      Object.defineProperty(el, "matches", {
        configurable: true,
        value: (sel: string) => (sel === ":hover" ? state.hovered.has(el) : orig(sel)),
      });
    }
    // Parent menu on right edge (left=1227..1427); More submenu opens to its left (986..1223, top=245..393).
    Object.defineProperty(parent, "getBoundingClientRect", {
      value: () => rect(1227, 44, 200, 360),
    });
    Object.defineProperty(moreTrigger, "getBoundingClientRect", {
      value: () => rect(1231, 249, 192, 28),
    });
    Object.defineProperty(styleTrigger, "getBoundingClientRect", {
      value: () => rect(1231, 314, 192, 28),
    });
    Object.defineProperty(moreSub, "offsetWidth", { value: 237 });
    Object.defineProperty(moreSub, "offsetHeight", { value: 148 });
    Object.defineProperty(moreSub, "getBoundingClientRect", {
      value: () => {
        const left = Number.parseFloat(moreSub.style.left);
        const top = Number.parseFloat(moreSub.style.top);
        return Number.isFinite(left) && Number.isFinite(top)
          ? rect(left, top, 237, 148)
          : rect(0, 0, 237, 148);
      },
    });
    Object.defineProperty(styleSub, "offsetWidth", { value: 280 });
    Object.defineProperty(styleSub, "offsetHeight", { value: 200 });
    Object.defineProperty(styleSub, "getBoundingClientRect", {
      value: () => rect(943, 210, 280, 200),
    });

    // Open parent menu.
    await act(async () => {
      parent.showPopover();
    });

    const pointer = (type: string, target: HTMLElement, x: number, y: number) => {
      const ev = new view.Event(type, {
        bubbles: type !== "pointerenter" && type !== "pointerleave",
      });
      Object.assign(ev, { clientX: x, clientY: y });
      target.dispatchEvent(ev);
    };

    return {
      state,
      parent,
      moreTrigger,
      styleTrigger,
      moveRow,
      separator,
      moreSub,
      styleSub,
      pointer,
      triggerAddRow: () => addRow?.(),
      cleanup: async () => {
        await act(async () => root.unmount());
        container.remove();
      },
    };
  }

  test("places submenu synchronously on open, sets apex on enter, and keeps More open when crossing Style toward More's submenu", async () => {
    const h = await mountMenu();
    try {
      // Enter More trigger (no extra pointermove before leaving): opens and places synchronously.
      await act(async () => {
        h.state.hovered.add(h.moreTrigger);
        h.pointer("pointerover", h.moreTrigger, 1360, 263);
        h.pointer("pointerenter", h.moreTrigger, 1360, 263);
      });
      expect(h.state.open.has(h.moreSub)).toBe(true);
      expect(Number.parseFloat(h.moreSub.style.left)).toBe(990);
      expect(Number.parseFloat(h.moreSub.style.top)).toBe(245);

      // Slide diagonally across Move to and across sibling submenu trigger Style › toward More's lower item.
      await act(async () => {
        h.state.hovered.delete(h.moreTrigger);
        h.state.hovered.add(h.moveRow);
        h.pointer("pointerover", h.moveRow, 1300, 295);
        h.pointer("pointermove", h.moveRow, 1300, 295);
      });
      expect(h.state.open.has(h.moreSub)).toBe(true);

      await act(async () => {
        h.state.hovered.delete(h.moveRow);
        h.state.hovered.add(h.styleTrigger);
        h.pointer("pointerover", h.styleTrigger, 1255, 325);
        h.pointer("pointerenter", h.styleTrigger, 1255, 325);
      });
      // Crossing Style › on the way to More › keeps More open and does not open Style.
      expect(h.state.open.has(h.moreSub)).toBe(true);
      expect(h.state.open.has(h.styleSub)).toBe(false);

      // Resting 300ms on Style › lets Style take over.
      await act(async () => {
        vi.advanceTimersByTime(350);
      });
      expect(h.state.open.has(h.moreSub)).toBe(false);
      expect(h.state.open.has(h.styleSub)).toBe(true);

      // Entering Style's submenu clears the slide state; closing Style while crossing More cancels any handoff.
      await act(async () => {
        h.pointer("pointerenter", h.styleSub, 1100, 300);
        h.state.hovered.delete(h.styleTrigger);
        h.state.hovered.add(h.moreTrigger);
        h.pointer("pointerover", h.moreTrigger, 1360, 263);
        h.pointer("pointerenter", h.moreTrigger, 1360, 263);
      });
      expect(h.state.open.has(h.moreSub)).toBe(true);
      await act(async () => {
        h.state.hovered.delete(h.moreTrigger);
        h.state.hovered.add(h.styleTrigger);
        h.pointer("pointerover", h.styleTrigger, 1255, 325);
        h.pointer("pointerenter", h.styleTrigger, 1255, 325);
        // Dismiss More via Escape (hidePopover) during the 300ms delay: Style must NOT pop open later.
        h.moreSub.hidePopover();
        vi.advanceTimersByTime(350);
      });
      expect(h.state.open.has(h.moreSub)).toBe(false);
      expect(h.state.open.has(h.styleSub)).toBe(false);
    } finally {
      await h.cleanup();
    }
  });

  test("moving slowly over a separator or leaving a crossed row into the gap does not close the submenu", async () => {
    const h = await mountMenu();
    try {
      await act(async () => {
        h.state.hovered.add(h.moreTrigger);
        h.pointer("pointerover", h.moreTrigger, 1360, 263);
        h.pointer("pointerenter", h.moreTrigger, 1360, 263);
        h.pointer("pointermove", h.moreTrigger, 1360, 263);
      });
      await act(async () => {
        h.state.hovered.delete(h.moreTrigger);
        h.state.hovered.add(h.moveRow);
        h.pointer("pointerover", h.moveRow, 1300, 295);
      });
      // Slowly glide over the separator (non-item) for 400ms in 50ms steps while still inside triangle.
      h.state.hovered.delete(h.moveRow);
      for (let i = 0; i < 8; i++) {
        await act(async () => {
          vi.advanceTimersByTime(50);
          h.pointer("pointermove", h.separator, 1295 - i * 8, 296 + i * 2);
        });
      }
      expect(h.state.open.has(h.moreSub)).toBe(true);

      // Pointer leaves moveRow into the 4px gap between menus (neither moveRow nor moreSub is :hover):
      // timer firing must NOT close moreSub because the pointer is not resting on moveRow.
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      expect(h.state.open.has(h.moreSub)).toBe(true);
    } finally {
      await h.cleanup();
    }
  });

  test("a row arriving in the parent menu while a submenu is open does not close it or steal focus", async () => {
    const h = await mountMenu();
    try {
      await act(async () => {
        h.state.hovered.add(h.moreTrigger);
        h.pointer("pointerover", h.moreTrigger, 1360, 263);
        h.pointer("pointerenter", h.moreTrigger, 1360, 263);
        h.pointer("pointermove", h.moreTrigger, 1360, 263);
      });
      expect(h.state.open.has(h.moreSub)).toBe(true);

      // A new row arrives in the parent menu above More ›, shifting another row (e.g. Style ›) under the stationary pointer.
      await act(async () => {
        h.triggerAddRow();
      });
      await act(async () => {
        h.state.hovered.delete(h.moreTrigger);
        h.state.hovered.add(h.styleTrigger);
        // Synthetic pointerover/pointerenter at the exact same pointer coordinates (pointer did not move).
        h.pointer("pointerover", h.styleTrigger, 1360, 263);
        h.pointer("pointerenter", h.styleTrigger, 1360, 263);
      });
      expect(h.state.open.has(h.moreSub)).toBe(true);
      expect(h.state.open.has(h.styleSub)).toBe(false);
    } finally {
      await h.cleanup();
    }
  });
});
