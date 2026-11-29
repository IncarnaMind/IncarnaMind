/**
 * Menus and submenus opened by the pointer while an input holds the keyboard mark themselves with
 * `data-pointer-open` so their focused checked item draws no focus ring — including while hovered —
 * while keyboard-opened menus and arrow-key navigation restore the focus ring (#3815).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

const { usePopoverMenu, useSubmenu } = await import(
  "../../src/renderer/src/components/usePopoverMenu"
);

function Harness() {
  const menu = usePopoverMenu();
  const submenu = useSubmenu();
  return createElement(
    "div",
    null,
    createElement("button", { type: "button", ...menu.buttonProps, "data-testid": "trigger" }),
    createElement(
      "div",
      { ...menu.menuProps, "data-testid": "menu" },
      createElement(
        "button",
        {
          type: "button",
          role: "menuitemradio",
          "aria-checked": "true",
          "data-testid": "checked-item",
        },
        "Checked",
      ),
      createElement("button", {
        type: "button",
        ...submenu.itemProps,
        "data-testid": "sub-trigger",
      }),
      createElement(
        "div",
        { ...submenu.menuProps, "data-testid": "submenu" },
        createElement(
          "button",
          {
            type: "button",
            role: "menuitemradio",
            "aria-checked": "true",
            "data-testid": "sub-checked-item",
          },
          "Sub checked",
        ),
      ),
    ),
  );
}

const toggleOpen = (el: HTMLElement) => {
  const ev = new view.Event("beforetoggle", { bubbles: false });
  Object.defineProperty(ev, "newState", { value: "open" });
  el.dispatchEvent(ev);
};

describe("pointer-opened menus and submenus suppress the checked item focus ring (#3815)", () => {
  // protects=pointer-opened top-level menus and submenus set data-pointer-open and clear it on arrow-key navigation, while keyboard-opened menus leave data-pointer-open unset (#3815); fails_when=submenus miss data-pointer-open, mousedown doesn't mark pointer input, or keyboard navigation stays suppressed
  test("sets data-pointer-open on pointer open for menus and submenus, clears on keyboard navigation", async () => {
    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(Harness));
      });
      const menuEl = container.querySelector('[data-testid="menu"]') as HTMLElement;
      const subEl = container.querySelector('[data-testid="submenu"]') as HTMLElement;
      expect(menuEl).not.toBeNull();
      expect(subEl).not.toBeNull();
      for (const el of [menuEl, subEl]) {
        const original = el.matches.bind(el);
        Object.defineProperty(el, "matches", {
          configurable: true,
          value: (selector: string) => (selector === ":popover-open" ? true : original(selector)),
        });
      }

      // Pointer open (pointerdown / mousedown): sets data-pointer-open on both menu and submenu.
      await act(async () => {
        page.dispatchEvent(new view.Event("mousedown", { bubbles: true }));
        toggleOpen(menuEl);
        toggleOpen(subEl);
      });
      expect(menuEl.hasAttribute("data-pointer-open")).toBe(true);
      expect(subEl.hasAttribute("data-pointer-open")).toBe(true);

      // ArrowDown in each clears data-pointer-open so keyboard users get the focus ring back.
      const key = (name: string) =>
        Object.assign(new view.Event("keydown", { bubbles: true }), { key: name });
      await act(async () => {
        menuEl.dispatchEvent(key("ArrowDown"));
        subEl.dispatchEvent(key("ArrowDown"));
      });
      expect(menuEl.hasAttribute("data-pointer-open")).toBe(false);
      expect(subEl.hasAttribute("data-pointer-open")).toBe(false);

      // Keyboard open: neither sets data-pointer-open.
      await act(async () => {
        page.dispatchEvent(key("Enter"));
        toggleOpen(menuEl);
        toggleOpen(subEl);
      });
      expect(menuEl.hasAttribute("data-pointer-open")).toBe(false);
      expect(subEl.hasAttribute("data-pointer-open")).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  // protects=CSS suppresses outline on :focus-visible inside pointer-opened menus unconditionally (not gated on :not(:hover), which re-drew the blue ring on hover) (#3815); fails_when=hovering the focused checked item draws an outline
  test("styles.css suppresses outline on :focus-visible even when hovered", () => {
    const css = readFileSync(resolve(__dirname, "../../src/renderer/src/styles.css"), "utf8");
    expect(css).toMatch(
      /\[role="menu"\]\[data-pointer-open\] :focus-visible\s*\{\s*outline:\s*none;\s*\}/,
    );
  });
});
