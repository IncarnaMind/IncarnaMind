/**
 * Verifies two layout/focus invariants from the random walk:
 * 1. Seed 76: when a hidden sidebar panel is `inert`, closing a modal opened from `sidebar-footer`
 *    never returns focus to the off-screen sidebar control and falls back to the shown tab.
 * 2. Seed 85: `.claim-quote-open` and `.claim-part-quote` collapse hanging soft-wrap spaces
 *    (`white-space: pre-line`) and break long words (`overflow-wrap: anywhere`) inside a bounded
 *    control box so quoted words never run out of their button.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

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
  checkVisibility?: () => boolean;
};
htmlProto.focus = function focus(this: HTMLElement) {
  if (!this.isConnected || this.closest("[inert]")) return;
  activeEl = this;
};
htmlProto.checkVisibility = function checkVisibility(this: HTMLElement) {
  return this.isConnected && !this.hasAttribute("hidden");
};
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom.defaultView.document,
  Node: dom.defaultView.Node,
  Element: dom.defaultView.Element,
  HTMLElement: dom.defaultView.HTMLElement,
  HTMLInputElement: dom.defaultView.HTMLInputElement,
  HTMLTextAreaElement: dom.defaultView.HTMLTextAreaElement,
  SVGElement: dom.defaultView.SVGElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { focusPageFallback, useFocusReturn } = await import(
  "../../src/renderer/src/components/useFocusReturn"
);

describe("folded sidebar inert focus return and claim quote containment", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    activeEl = document.body;
  });

  it("never returns modal focus to sidebar-footer inside an inert folded sidebar panel", () => {
    host = document.createElement("div");
    host.innerHTML = `
      <div data-testid="sidebar-panel" data-hidden="true">
        <div data-testid="sidebar-footer"><button type="button" id="settings-btn">Settings</button></div>
      </div>
      <div data-testid="tab-group" data-focused="true">
        <button type="button" role="tab" aria-selected="true" id="shown-tab">Harbour brief</button>
      </div>
      <dialog open id="settings-dialog"><button type="button" id="close-btn">Close</button></dialog>
    `;
    document.body.appendChild(host);

    const panel = host.querySelector<HTMLElement>('[data-testid="sidebar-panel"]');
    const settingsBtn = host.querySelector<HTMLButtonElement>("#settings-btn");
    const shownTab = host.querySelector<HTMLButtonElement>("#shown-tab");
    const dialog = host.querySelector<HTMLElement>("#settings-dialog");
    if (!panel || !settingsBtn || !shownTab || !dialog) throw new Error("Missing test DOM.");

    const focusRef: { current: ReturnType<typeof useFocusReturn> | null } = { current: null };
    function Harness() {
      focusRef.current = useFocusReturn();
      return null;
    }
    const mount = document.createElement("div");
    host.appendChild(mount);
    root = createRoot(mount);
    act(() => {
      root?.render(createElement(Harness));
    });

    // Settings opened while sidebar was visible/peeking, then sidebar folded inert before close.
    settingsBtn.focus();
    expect(document.activeElement).toBe(settingsBtn);
    focusRef.current?.remember();

    panel.setAttribute("inert", "");
    dialog.removeAttribute("open");
    activeEl = document.body;

    const gaveBack = focusRef.current?.giveBack(dialog);
    expect(gaveBack).toBe(false);
    expect(document.activeElement).not.toBe(settingsBtn);
    expect(focusPageFallback(dialog)).toBe(true);
    expect(document.activeElement).toBe(shownTab);
  });

  it("wraps claim quote buttons with pre-line and overflow-wrap anywhere inside a bounded box", () => {
    const css = readFileSync(resolve(__dirname, "../../src/renderer/src/styles.css"), "utf8");
    const openBlock = css.match(
      /\.claim-card \.citation-card-quote blockquote,\s*\.claim-quote-open\s*\{([^}]+)\}/,
    );
    const openBox = [...css.matchAll(/\.claim-quote-open\s*\{([^}]+)\}/g)].at(-1);
    const partQuote = css.match(/\.claim-part-quote\s*\{([^}]+)\}/);

    expect(openBlock?.[1]).toContain("white-space: pre-line;");
    expect(openBlock?.[1]).toContain("overflow-wrap: anywhere;");
    expect(openBox?.[1]).toContain("box-sizing: border-box;");
    expect(openBox?.[1]).toContain("max-width: 100%;");
    expect(partQuote?.[1]).toContain("white-space: pre-line;");
    expect(partQuote?.[1]).toContain("overflow-wrap: anywhere;");
  });
});
