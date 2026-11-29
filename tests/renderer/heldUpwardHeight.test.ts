import { DOMParser } from "linkedom";
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/*
 * Holding the upward conversation body's height only while the User's pointer is moving in the
 * panel/approach band (plus a brief rest), resting on the top row, opening its menu, or focusing
 * a top-row control (#3795): natural height when unattended or parked in the body, zero shift
 * while reaching for or using the top row.
 */

const PANEL_BOUNDS = { left: 400, right: 1000, top: 645, bottom: 797 };
const HEAD_BOUNDS = { left: 400, right: 1000, top: 645, bottom: 681 };

let container: HTMLElement;
let root: Root;
let win: Window & typeof globalThis;
let bodyHeight = 122;
let latest: { heldHeight: number | null; setMenuOpen: (open: boolean) => void } | null = null;
let mod: typeof import("../../src/renderer/src/components/noteAsk/useHeldUpwardHeight");

function dispatchPointer(type: "pointermove" | "pointerdown", x: number, y: number) {
  const event = new win.Event(type, { bubbles: true }) as PointerEvent;
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: y });
  win.dispatchEvent(event);
}

const rectOf = (bounds: typeof PANEL_BOUNDS) => ({
  ...bounds,
  x: bounds.left,
  y: bounds.top,
  width: bounds.right - bounds.left,
  height: bounds.bottom - bounds.top,
  toJSON: () => bounds,
});

function PanelHarness({ active }: { active: boolean }) {
  const panelRef = useRef<HTMLDivElement>(null);
  latest = mod.useHeldUpwardHeight(active, panelRef);
  return createElement(
    "div",
    {
      ref: (el: HTMLDivElement | null) => {
        panelRef.current = el;
        if (el) el.getBoundingClientRect = () => rectOf(PANEL_BOUNDS);
      },
      "data-testid": "note-ask-panel",
    },
    createElement(
      "div",
      {
        "data-testid": "note-ask-panel-head",
        ref: (el: HTMLDivElement | null) => {
          if (el) el.getBoundingClientRect = () => rectOf(HEAD_BOUNDS);
        },
      },
      createElement("button", { type: "button", "data-testid": "conversation-name" }, "Chat"),
    ),
    createElement("div", {
      "data-testid": "note-conversation-body",
      ref: (el: HTMLDivElement | null) => {
        if (el) {
          Object.defineProperty(el, "offsetHeight", {
            configurable: true,
            get: () => bodyHeight,
          });
        }
      },
    }),
  );
}

beforeEach(async () => {
  vi.useFakeTimers();
  bodyHeight = 122;
  latest = null;
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  win = document.defaultView;
  const globals: Record<string, unknown> = {
    document,
    window: win,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Event: win.Event,
    Node: win.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
  vi.resetModules();
  mod = await import("../../src/renderer/src/components/noteAsk/useHeldUpwardHeight");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function renderHarness(active: boolean) {
  await act(async () => {
    root.render(createElement(PanelHarness, { active }));
  });
}

describe("held upward conversation height (#3795)", () => {
  // protects=pointer geometry separates the top row, the body + 82 px top approach band, and the input area below; fails_when=hovering the input freezes the panel, or top-row / approach-band bounds drift
  test("classifies top row, body/approach band, and excluded input area", () => {
    const {
      APPROACH_BAND_PX,
      POINTER_REST_MS,
      isPointerNearPanel,
      isPointerOnHead,
      shouldHoldUpwardHeight,
    } = mod;
    expect(APPROACH_BAND_PX).toBe(82);
    expect(POINTER_REST_MS).toBe(500);
    expect(isPointerNearPanel(null, PANEL_BOUNDS)).toBe(false);
    expect(isPointerNearPanel({ x: 500, y: 700 }, null)).toBe(false);
    expect(isPointerOnHead(null, HEAD_BOUNDS)).toBe(false);
    expect(isPointerOnHead({ x: 500, y: 660 }, null)).toBe(false);

    // Top row vs body vs approach band.
    expect(isPointerOnHead({ x: 500, y: 660 }, HEAD_BOUNDS)).toBe(true);
    expect(isPointerOnHead({ x: 500, y: 720 }, HEAD_BOUNDS)).toBe(false);
    expect(isPointerNearPanel({ x: 500, y: 720 }, PANEL_BOUNDS)).toBe(true);
    expect(
      isPointerNearPanel({ x: 500, y: PANEL_BOUNDS.top - APPROACH_BAND_PX }, PANEL_BOUNDS),
    ).toBe(true);
    expect(
      isPointerNearPanel({ x: 500, y: PANEL_BOUNDS.top - APPROACH_BAND_PX - 1 }, PANEL_BOUNDS),
    ).toBe(false);

    // Input/handle below panel.bottom is excluded.
    expect(isPointerNearPanel({ x: 500, y: PANEL_BOUNDS.bottom + 1 }, PANEL_BOUNDS)).toBe(false);
    expect(isPointerNearPanel({ x: 500, y: 854 }, PANEL_BOUNDS)).toBe(false);

    expect(
      shouldHoldUpwardHeight({
        pointerOnHead: false,
        pointerMovingNear: false,
        menuOpen: false,
        headFocused: false,
      }),
    ).toBe(false);
    expect(
      shouldHoldUpwardHeight({
        pointerOnHead: true,
        pointerMovingNear: false,
        menuOpen: false,
        headFocused: false,
      }),
    ).toBe(true);
    expect(
      shouldHoldUpwardHeight({
        pointerOnHead: false,
        pointerMovingNear: true,
        menuOpen: false,
        headFocused: false,
      }),
    ).toBe(true);
  });

  // protects=moving in the body or approach band holds until POINTER_REST_MS after the last move/pointerdown, then releases so the body grows naturally, and moving again holds at the new height; fails_when=a parked pointer in the body keeps the height frozen forever, pointerdown fails to refresh the hold, or moving after release reuses the stale height
  test("holds while moving in the body, releases past the rest so it grows, and re-holds at the new height on a later move", async () => {
    await renderHarness(true);
    expect(latest?.heldHeight).toBeNull();

    // Pointer in the input area below panel.bottom never holds.
    await act(async () => dispatchPointer("pointermove", 600, 854));
    expect(latest?.heldHeight).toBeNull();

    // Moving in the body holds at 122 px.
    await act(async () => dispatchPointer("pointermove", 600, 720));
    expect(latest?.heldHeight).toBe(122);

    // Content grows while held, and pointerdown refreshes the rest window without re-measuring.
    bodyHeight = 204;
    await act(async () => {
      vi.advanceTimersByTime(mod.POINTER_REST_MS - 100);
    });
    expect(latest?.heldHeight).toBe(122);
    await act(async () => dispatchPointer("pointerdown", 600, 720));
    await act(async () => {
      vi.advanceTimersByTime(mod.POINTER_REST_MS - 100);
    });
    expect(latest?.heldHeight).toBe(122);

    // Staying parked past POINTER_REST_MS releases so the body grows naturally.
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(latest?.heldHeight).toBeNull();

    // Moving again after release holds at the new grown height (204 px).
    await act(async () => dispatchPointer("pointermove", 602, 720));
    expect(latest?.heldHeight).toBe(204);
  });

  // protects=a pointer parked on the top row keeps holding past the rest window; menu open and head focus also hold independently; fails_when=resting on the top row times out and lets the header jump, or clearing one signal drops an active hold
  test("keeps holding while parked on the top row past the rest, and combines with menu and head focus", async () => {
    await renderHarness(true);
    const button = container.querySelector<HTMLElement>('[data-testid="conversation-name"]');
    if (!button) throw new Error("Missing conversation-name button");

    // Moving onto the top row holds indefinitely with no rest timer.
    await act(async () => dispatchPointer("pointermove", 500, 660));
    expect(latest?.heldHeight).toBe(122);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      vi.advanceTimersByTime(mod.POINTER_REST_MS * 10);
    });
    expect(latest?.heldHeight).toBe(122);

    // Moving off the top row to outside releases immediately unless menu or focus holds.
    await act(async () => latest?.setMenuOpen(true));
    await act(async () => dispatchPointer("pointermove", 10, 10));
    expect(latest?.heldHeight).toBe(122);

    await act(async () => {
      button.dispatchEvent(new win.Event("focusin", { bubbles: true }));
    });
    await act(async () => latest?.setMenuOpen(false));
    expect(latest?.heldHeight).toBe(122);

    await act(async () => {
      const focusOut = new win.Event("focusout", { bubbles: true }) as FocusEvent;
      Object.defineProperty(focusOut, "relatedTarget", { value: win.document.body });
      button.dispatchEvent(focusOut);
    });
    expect(latest?.heldHeight).toBeNull();
  });

  // protects=the rest timer is cleared both when the panel stops being upward and on unmount; fails_when=a dangling timer fires after folding, moving left, or unmounting
  test("clears the pending rest timer when inactive and on unmount", async () => {
    await renderHarness(true);
    await act(async () => dispatchPointer("pointermove", 600, 720));
    expect(latest?.heldHeight).toBe(122);
    expect(vi.getTimerCount()).toBe(1);

    // Panel stops being upward (folded or moved to left column): clears timer immediately.
    await renderHarness(false);
    expect(latest?.heldHeight).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    // Re-activate, start another rest timer, then unmount: clears timer cleanly.
    await renderHarness(true);
    await act(async () => dispatchPointer("pointermove", 600, 720));
    expect(vi.getTimerCount()).toBe(1);
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    // Re-create root for afterEach cleanup.
    root = createRoot(container);
  });
});
