import { EventEmitter } from "node:events";
import type { BrowserWindow, Rectangle } from "electron";
import { beforeEach, expect, test, vi } from "vitest";
import { keepWindowsOnScreen } from "../../src/main/windowFit";

const screen = vi.hoisted(() => ({
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  listeners: new Map<string, (...args: unknown[]) => void>(),
  on(event: string, listener: (...args: unknown[]) => void) {
    this.listeners.set(event, listener);
  },
  getDisplayMatching() {
    return { workArea: this.workArea };
  },
}));
vi.mock("electron", () => ({ screen }));

const MIN = { width: 640, height: 460 };
const SMALL = { x: 0, y: 0, width: 1280, height: 688 };

class Window extends EventEmitter {
  least = [0, 0];
  constructor(
    public bounds: Rectangle,
    readonly maximized = false,
  ) {
    super();
  }
  isDestroyed = () => false;
  isMinimized = () => false;
  isFullScreen = () => false;
  isMaximized = () => this.maximized;
  getNormalBounds = () => this.bounds;
  setBounds = (bounds: Rectangle) => {
    this.bounds = bounds;
  };
  setMinimumSize = (...least: number[]) => {
    this.least = least;
  };
}

const kept = (...windows: Window[]) => {
  keepWindowsOnScreen(() => windows as unknown as BrowserWindow[], MIN);
  return windows;
};
const say = (event: string, ...args: unknown[]) => screen.listeners.get(event)?.({}, ...args);

beforeEach(() => {
  screen.workArea = { ...SMALL };
});

// protects=a window whose screen was taken away is whole on the one left; fails_when=its foot stays
// under the taskbar or a maximized window is resized; no_claim=where the system first moves it.
test("a window whose screen is taken away fits the one it lands on", () => {
  const [plain, maximized] = kept(
    new Window({ x: 200, y: 100, width: 1600, height: 900 }),
    new Window({ x: 200, y: 100, width: 1600, height: 900 }, true),
  );
  say("display-removed");
  expect(plain?.bounds).toEqual(SMALL);
  expect(maximized?.bounds.width).toBe(1600);
});

test("a change of scale fits the window; the taskbar or the Dock showing itself moves nothing", () => {
  const [window] = kept(new Window({ x: 200, y: 100, width: 1200, height: 660 }));
  say("display-metrics-changed", {}, ["workArea"]);
  expect(window?.bounds).toEqual({ x: 200, y: 100, width: 1200, height: 660 });
  say("display-metrics-changed", {}, ["workArea", "scaleFactor"]);
  expect(window?.bounds).toEqual({ x: 80, y: 28, width: 1200, height: 660 });
});

test("a window that fits keeps its place, and a screen lower than the smallest window lowers it", () => {
  screen.workArea = { x: 0, y: 0, width: 780, height: 411 };
  const [window] = kept(new Window({ x: 10, y: 0, width: 700, height: 400 }));
  say("display-removed");
  expect(window?.bounds).toEqual({ x: 10, y: 0, width: 700, height: 400 });
  expect(window?.least).toEqual([640, 411]);
});
