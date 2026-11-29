import { DOMParser } from "linkedom";
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/*
 * Holding the upward conversation body's height only while the User's pointer, menu or keyboard
 * focus is on its top row (#3795): natural height when unattended, zero shift while reaching for
 * or using the top row, and immediate release once they leave.
 */

const BOUNDS = { left: 400, right: 1000, top: 645, bottom: 797 };

let container: HTMLElement;
let root: Root;
let win: Window & typeof globalThis;
let bodyHeight = 122;
let latest: { heldHeight: number | null; setMenuOpen: (open: boolean) => void } | null = null;
let mod: typeof import("../../src/renderer/src/components/noteAsk/useHeldUpwardHeight");

function movePointer(x: number, y: number) {
  const event = new win.Event("pointermove", { bubbles: true }) as PointerEvent;
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: y });
  win.dispatchEvent(event);
}

function PanelHarness({ active }: { active: boolean }) {
  const panelRef = useRef<HTMLDivElement>(null);
  latest = mod.useHeldUpwardHeight(active, panelRef);
  return createElement(
    "div",
    {
      ref: (el: HTMLDivElement | null) => {
        panelRef.current = el;
        if (el) {
          el.getBoundingClientRect = () => ({
            ...BOUNDS,
            x: BOUNDS.left,
            y: BOUNDS.top,
            width: BOUNDS.right - BOUNDS.left,
            height: BOUNDS.bottom - BOUNDS.top,
            toJSON: () => BOUNDS,
          });
        }
      },
      "data-testid": "note-ask-panel",
    },
    createElement(
      "div",
      { "data-testid": "note-ask-panel-head" },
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
});

async function renderHarness(active: boolean) {
  await act(async () => {
    root.render(createElement(PanelHarness, { active }));
  });
}

describe("held upward conversation height (#3795)", () => {
  // protects=the pointer check covers the panel and its top approach band while leaving the input and handle below the panel free to grow naturally; fails_when=hovering the input freezes the panel, or descending into the approach band fails to hold it
  test("detects pointer inside panel and approach band, excluding input area below", () => {
    const { APPROACH_BAND_PX, isPointerNearPanel, shouldHoldUpwardHeight } = mod;
    expect(APPROACH_BAND_PX).toBe(82);
    expect(isPointerNearPanel(null, BOUNDS)).toBe(false);
    expect(isPointerNearPanel({ x: 500, y: 700 }, null)).toBe(false);

    // Inside the panel and on its top row.
    expect(isPointerNearPanel({ x: 500, y: 655 }, BOUNDS)).toBe(true);
    expect(isPointerNearPanel({ x: 500, y: 797 }, BOUNDS)).toBe(true);

    // Inside the 82 px approach band above the top row (and boundary).
    expect(isPointerNearPanel({ x: 500, y: BOUNDS.top - 40 }, BOUNDS)).toBe(true);
    expect(isPointerNearPanel({ x: 500, y: BOUNDS.top - APPROACH_BAND_PX }, BOUNDS)).toBe(true);
    expect(isPointerNearPanel({ x: 500, y: BOUNDS.top - APPROACH_BAND_PX - 1 }, BOUNDS)).toBe(
      false,
    );

    // Below panel.bottom (handle toggle and Note input): must not hold.
    expect(isPointerNearPanel({ x: 500, y: BOUNDS.bottom + 1 }, BOUNDS)).toBe(false);
    expect(isPointerNearPanel({ x: 500, y: 854 }, BOUNDS)).toBe(false);

    // Horizontally outside.
    expect(isPointerNearPanel({ x: BOUNDS.left - 1, y: 700 }, BOUNDS)).toBe(false);
    expect(isPointerNearPanel({ x: BOUNDS.right + 1, y: 700 }, BOUNDS)).toBe(false);

    expect(
      shouldHoldUpwardHeight({ pointerNear: false, menuOpen: false, headFocused: false }),
    ).toBe(false);
    expect(shouldHoldUpwardHeight({ pointerNear: true, menuOpen: false, headFocused: false })).toBe(
      true,
    );
    expect(shouldHoldUpwardHeight({ pointerNear: false, menuOpen: true, headFocused: false })).toBe(
      true,
    );
    expect(shouldHoldUpwardHeight({ pointerNear: false, menuOpen: false, headFocused: true })).toBe(
      true,
    );
  });

  // protects=pointer over the panel or its top approach band locks the body's current height without re-measuring as steps arrive, and releases when the pointer moves away; fails_when=the held height drifts while held, input-area clicks hold the panel, or leaving fails to release
  test("holds on pointer over panel or approach band, stays fixed as content grows, and releases on leave", async () => {
    await renderHarness(true);
    expect(latest?.heldHeight).toBeNull();

    // Pointer in the input area below panel.bottom leaves height unheld.
    await act(async () => movePointer(600, 854));
    expect(latest?.heldHeight).toBeNull();

    // Pointer enters the approach band above the top row: holds current 122 px height.
    await act(async () => movePointer(600, BOUNDS.top - 40));
    expect(latest?.heldHeight).toBe(122);

    // Content grows while held: moving pointer within panel keeps the original 122 px lock.
    bodyHeight = 204;
    await act(async () => movePointer(600, 660));
    expect(latest?.heldHeight).toBe(122);

    // Pointer leaves far above: releases so the body grows to natural height.
    await act(async () => movePointer(10, 10));
    expect(latest?.heldHeight).toBeNull();
  });

  // protects=opening the top-row menu or focusing a control in the top row holds the height even with the pointer away, and stays held until every signal clears or the upward panel closes; fails_when=clearing one signal drops a hold while another is active, or closing upward leaves a stale height
  test("holds for open menu and head focus, combines signals cleanly, and clears when inactive", async () => {
    await renderHarness(true);
    const panel = container.querySelector<HTMLElement>('[data-testid="note-ask-panel"]');
    const button = container.querySelector<HTMLElement>('[data-testid="conversation-name"]');
    if (!panel || !button) throw new Error("Missing harness elements");

    // Menu opens while pointer is away -> holds at 122 px.
    await act(async () => latest?.setMenuOpen(true));
    expect(latest?.heldHeight).toBe(122);

    // Pointer enters and then leaves while menu stays open -> remains held.
    await act(async () => movePointer(600, 660));
    await act(async () => movePointer(10, 10));
    expect(latest?.heldHeight).toBe(122);

    // Focus moves into top row before menu closes -> stays held after menu closes.
    await act(async () => {
      const focusIn = new win.Event("focusin", { bubbles: true });
      button.dispatchEvent(focusIn);
    });
    await act(async () => latest?.setMenuOpen(false));
    expect(latest?.heldHeight).toBe(122);

    // Focus leaves top row to document body -> releases.
    await act(async () => {
      const focusOut = new win.Event("focusout", { bubbles: true }) as FocusEvent;
      Object.defineProperty(focusOut, "relatedTarget", { value: win.document.body });
      button.dispatchEvent(focusOut);
    });
    expect(latest?.heldHeight).toBeNull();

    // Holding again and closing upward (active = false) releases cleanly.
    bodyHeight = 178;
    await act(async () => latest?.setMenuOpen(true));
    expect(latest?.heldHeight).toBe(178);
    await renderHarness(false);
    expect(latest?.heldHeight).toBeNull();
  });
});
