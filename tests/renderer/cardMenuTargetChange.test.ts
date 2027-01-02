/**
 * Protects stepping through checks on an open card (`CardMenu` / `ObjectMenu` / `useScannedQuote`):
 * - Changing `id` on `CardMenu` keeps the same `check-menu` button mounted (no remounted top-layer
 *   button/popover ghost in the AX tree) while immediately closing an open `⋯` menu.
 * - Re-opening `⋯` after the check changes runs the new check's actions, never the previous one's.
 * - `useScannedQuote` clears stale scan results as soon as the Citation attributes change.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CitationAttributes, ScannedQuote } from "../../src/core/api";
import type { CardAction } from "../../src/renderer/src/editor/cardActions";

let root: Root | null = null;
let container: HTMLElement;
let readScannedQuoteMock = vi.fn<() => Promise<ScannedQuote | null>>();

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    readScannedQuote: (...args: unknown[]) => readScannedQuoteMock(...(args as [])),
  },
}));

beforeEach(() => {
  readScannedQuoteMock = vi.fn(() => Promise.resolve(null));
  const doc = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  doc.documentElement.dataset.motion = "off";
  const win = doc.defaultView;
  Object.assign(win, {
    incarnamind: new Proxy({ on: () => () => undefined }, { get: () => () => Promise.resolve([]) }),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    reportError: () => undefined,
    innerWidth: 1280,
    innerHeight: 800,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
  });
  win.HTMLElement.prototype.showPopover = function showPopover() {
    if (this.hasAttribute("data-popover-open")) return;
    this.setAttribute("data-popover-open", "true");
    const ev = new win.Event("beforetoggle") as unknown as { newState: string; oldState: string };
    ev.oldState = "closed";
    ev.newState = "open";
    this.dispatchEvent(ev as unknown as Event);
  };
  win.HTMLElement.prototype.hidePopover = function hidePopover() {
    if (!this.hasAttribute("data-popover-open")) return;
    this.removeAttribute("data-popover-open");
    const ev = new win.Event("beforetoggle") as unknown as { newState: string; oldState: string };
    ev.oldState = "open";
    ev.newState = "closed";
    this.dispatchEvent(ev as unknown as Event);
  };
  win.HTMLElement.prototype.checkVisibility = () => true;
  win.HTMLElement.prototype.getBoundingClientRect = () =>
    ({
      x: 100,
      y: 100,
      left: 100,
      top: 100,
      right: 220,
      bottom: 130,
      width: 120,
      height: 30,
      toJSON: () => ({}),
    }) as DOMRect;
  const rawMatches = win.HTMLElement.prototype.matches;
  Object.defineProperty(win.HTMLElement.prototype, "matches", {
    configurable: true,
    value(this: HTMLElement, selector: string) {
      if (selector === ":popover-open") return this.hasAttribute("data-popover-open");
      if (selector === ":focus-visible") return false;
      return rawMatches.call(this, selector);
    },
  });
  const rawQuerySelector = doc.querySelector.bind(doc);
  doc.querySelector = (selector: string) =>
    selector === "dialog:modal" ? null : rawQuerySelector(selector);

  for (const [name, value] of Object.entries({
    document: doc,
    window: win,
    HTMLElement: win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    Element: win.Element,
    Event: win.Event,
    FocusEvent: win.Event,
    Node: win.Node,
    MutationObserver: win.MutationObserver,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({
      getPropertyValue: () => "",
      overflowX: "visible",
      overflowY: "visible",
    }),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(name, value);
  }

  container = doc.createElement("div", {});
  doc.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

describe("CardMenu target change and useScannedQuote reset", () => {
  // protects=changing CardMenu id closes an open ⋯ menu without remounting the button, and subsequent menu clicks act on the new check; fails_when=the menu stays open across check changes or runs the old check's action
  test("closes an open ⋯ menu when the check id changes and runs the new check's action", async () => {
    const cardActionsPath = "../../src/renderer/src/editor/ClaimCardActions.tsx";
    const { CardMenu } = (await import(
      cardActionsPath
    )) as typeof import("../../src/renderer/src/editor/ClaimCardActions");
    const calls: string[] = [];
    const actionsFor = (id: string): CardAction[] => [
      {
        key: "remove",
        testId: "claim-remove",
        label: `Remove ${id}`,
        danger: true,
        onClick: () => calls.push(`remove:${id}`),
      },
    ];

    await act(() => {
      root?.render(
        createElement(CardMenu, {
          id: "chk-1",
          actions: actionsFor("chk-1"),
          about: [],
        }),
      );
    });

    const buttonBefore = container.querySelector<HTMLButtonElement>('[data-testid="check-menu"]');
    const menuEl = container.querySelector<HTMLDivElement>('[data-testid="check-actions"]');
    expect(buttonBefore).not.toBeNull();
    expect(menuEl).not.toBeNull();
    if (!buttonBefore || !menuEl) return;

    // Open ⋯ on chk-1
    await act(() => {
      menuEl.showPopover();
    });
    expect(menuEl.matches(":popover-open")).toBe(true);
    expect(menuEl.querySelector('[data-testid="claim-remove"]')?.textContent).toContain(
      "Remove chk-1",
    );

    // Step to chk-2 (without key={check.id} remounting CardMenu)
    await act(() => {
      root?.render(
        createElement(CardMenu, {
          id: "chk-2",
          actions: actionsFor("chk-2"),
          about: [],
        }),
      );
    });

    const buttonAfter = container.querySelector<HTMLButtonElement>('[data-testid="check-menu"]');
    expect(buttonAfter).toBe(buttonBefore);
    expect(menuEl.matches(":popover-open")).toBe(false);

    // Re-open ⋯ on chk-2 and press the action: must act on chk-2, never chk-1.
    await act(() => {
      menuEl.showPopover();
    });
    expect(menuEl.matches(":popover-open")).toBe(true);
    const removeBtn = menuEl.querySelector<HTMLButtonElement>('[data-testid="claim-remove"]');
    expect(removeBtn?.textContent).toContain("Remove chk-2");
    await act(() => {
      removeBtn?.click();
    });
    expect(calls).toEqual(["remove:chk-2"]);
    expect(menuEl.matches(":popover-open")).toBe(false);
  });

  // protects=useScannedQuote clears stale scan data immediately when Citation attributes change; fails_when=the old scan result stays visible while the new Citation loads
  test("useScannedQuote drops stale scan state immediately when attributes change", async () => {
    const scanPath = "../../src/renderer/src/editor/citationScan.tsx";
    const { useScannedQuote } = (await import(
      scanPath
    )) as typeof import("../../src/renderer/src/editor/citationScan");
    let resolveSecond!: (value: ScannedQuote | null) => void;
    readScannedQuoteMock
      .mockResolvedValueOnce({ from: "scan", unsure: ["uncertain"] })
      .mockImplementationOnce(
        () =>
          new Promise<ScannedQuote | null>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    let latest: ScannedQuote | null = null;
    function Probe({ attrs }: { attrs: CitationAttributes }) {
      latest = useScannedQuote(attrs);
      return null;
    }

    const first: CitationAttributes = {
      passageId: null,
      documentId: "doc-1",
      documentName: "Scan",
      contentHash: "h1",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "First quote",
      check: "found",
      checkReason: null,
    };
    const second: CitationAttributes = {
      passageId: null,
      documentId: "doc-2",
      documentName: "Clean",
      contentHash: "h2",
      pageFrom: 2,
      pageTo: 2,
      location: null,
      quote: "Second quote",
      check: "found",
      checkReason: null,
    };

    await act(async () => {
      root?.render(createElement(Probe, { attrs: first }));
    });
    expect(latest).toEqual({ from: "scan", unsure: ["uncertain"] });

    // Switch to a different Citation while its readScannedQuote is still pending: must NOT show old scan.
    await act(() => {
      root?.render(createElement(Probe, { attrs: second }));
    });
    expect(latest).toBeNull();

    await act(async () => {
      resolveSecond(null);
    });
    expect(latest).toBeNull();
  });
});
