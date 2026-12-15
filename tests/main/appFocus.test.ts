import { EventEmitter } from "node:events";
import type { App } from "electron";
import { describe, expect, test, vi } from "vitest";
import { watchAppFocus } from "../../src/main/appFocus";

describe("watchAppFocus (#4407)", () => {
  test("calls onFocus when returning from another app, ignores in-app window switches, and handles activate", () => {
    const emitter = new EventEmitter();
    let focused = true;
    const onFocus = vi.fn();
    const onActivate = vi.fn();

    watchAppFocus(emitter as unknown as Pick<App, "on">, () => focused, onFocus, onActivate);

    // Switching between two windows of this app keeps a focused window: do not re-trigger.
    focused = true;
    emitter.emit("browser-window-blur");
    emitter.emit("browser-window-focus");
    expect(onFocus).toHaveBeenCalledTimes(0);

    // Leaving the app leaves no focused window; returning triggers onFocus once.
    focused = false;
    emitter.emit("browser-window-blur");
    focused = true;
    emitter.emit("browser-window-focus");
    emitter.emit("browser-window-focus");
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledTimes(0);

    // Dock activation triggers both onFocus and onActivate and clears the blur latch.
    focused = false;
    emitter.emit("browser-window-blur");
    emitter.emit("activate");
    focused = true;
    emitter.emit("browser-window-focus");
    expect(onFocus).toHaveBeenCalledTimes(2);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });
});
