import { DOMParser } from "linkedom";
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { recoverMarginMarkFocus } from "../../src/renderer/src/editor/marginMarkFocus";
import { useLostEscape } from "../../src/renderer/src/editor/useLostEscape";

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
  vi.unstubAllGlobals();
});

function setupDom() {
  const dom = new DOMParser().parseFromString(
    "<!doctype html><html><body></body></html>",
    "text/html",
  );
  const win = dom.defaultView as unknown as typeof globalThis & {
    KeyboardEvent: typeof KeyboardEvent;
  };
  let active: unknown = dom.body;
  Object.defineProperty(dom, "activeElement", {
    configurable: true,
    get: () => active,
    set: (value: unknown) => {
      active = value;
    },
  });
  const proto = dom.createElement("button", {}).constructor.prototype as {
    focus?: () => void;
    scrollIntoView?: () => void;
  };
  proto.focus = function focus(this: unknown) {
    active = this;
  };
  proto.scrollIntoView = () => undefined;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", dom);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("HTMLButtonElement", win.HTMLButtonElement);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  return {
    dom,
    win,
    getActive: () => active,
    setActive: (el: unknown) => {
      active = el;
    },
  };
}

test("recoverMarginMarkFocus moves focus to the replacement mark on the same block or back to the Note", () => {
  const { dom, getActive, setActive } = setupDom();
  const layer = dom.createElement("div", {});
  const replacement = dom.createElement("button", {});
  replacement.setAttribute("data-mark-key", "check-new");
  layer.appendChild(replacement);
  dom.body.appendChild(layer);

  // Focus dropped to body when check-old unmounted and was replaced by check-new on the same block.
  setActive(dom.body);
  const returnToNote = vi.fn();
  const next = recoverMarginMarkFocus(
    layer as unknown as HTMLElement,
    { key: "check-old", blockId: "block-1" },
    [{ key: "check-new", blockId: "block-1" }],
    returnToNote,
  );
  expect(next).toEqual({ key: "check-new", blockId: "block-1" });
  expect(getActive()).toBe(replacement);
  expect(returnToNote).not.toHaveBeenCalled();

  // When no mark remains on that block, focus returns to the editor rather than staying on body.
  setActive(dom.body);
  const afterClear = recoverMarginMarkFocus(
    layer as unknown as HTMLElement,
    { key: "check-new", blockId: "block-1" },
    [],
    returnToNote,
  );
  expect(afterClear).toBeNull();
  expect(returnToNote).toHaveBeenCalledTimes(1);
});

test("useLostEscape closes an open selection menu on Escape even when focus moved to another control, unless a dialog is open", async () => {
  const { dom, setActive } = setupDom();
  const container = dom.createElement("div", {});
  const otherButton = dom.createElement("button", {});
  dom.body.appendChild(container);
  dom.body.appendChild(otherButton);
  const close = vi.fn();

  function Probe() {
    const open = useRef(true);
    useLostEscape(open, close);
    return null;
  }

  const root = createRoot(container as unknown as HTMLElement);
  cleanup = () => {
    act(() => root.unmount());
  };
  await act(async () => {
    root.render(createElement(Probe));
  });

  // Focus is on another control (e.g. a Change card button): Escape still closes the selection menu.
  setActive(otherButton);
  const escEvent = () => {
    const event = dom.createEvent("Event");
    event.initEvent("keydown", true, true);
    Object.assign(event, { key: "Escape", isComposing: false });
    return event;
  };
  dom.dispatchEvent(escEvent());
  expect(close).toHaveBeenCalledTimes(1);

  // If a modal dialog is open on top, Escape belongs to the dialog, not the selection menu behind it.
  const dialog = dom.createElement("dialog", {});
  dialog.setAttribute("open", "");
  dom.body.appendChild(dialog);
  dom.dispatchEvent(escEvent());
  expect(close).toHaveBeenCalledTimes(1);
});
