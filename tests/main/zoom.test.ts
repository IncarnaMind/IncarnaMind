import type { BrowserWindow } from "electron";
import { expect, test, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {} }));

const { applyAppZoom, limitAppZoomOnLoad } = await import("../../src/main/zoom");

test("zoom in stops at level four and zoom out still works", () => {
  let level = 0;
  const window = {
    isDestroyed: () => false,
    webContents: {
      getZoomLevel: () => level,
      setZoomLevel: (next: number) => {
        level = next;
      },
    },
  } as unknown as BrowserWindow;
  for (let step = 0; step < 12; step++) applyAppZoom(window, "in");
  expect(level).toBe(4);
  applyAppZoom(window, "out");
  expect(level).toBe(3.5);
});

test("a window restores an old larger zoom at level four", () => {
  let level = 8;
  let loaded = () => {};
  const window = {
    isDestroyed: () => false,
    webContents: {
      getZoomLevel: () => level,
      setZoomLevel: (next: number) => {
        level = next;
      },
      on: (event: string, listener: () => void) => {
        if (event === "did-finish-load") loaded = listener;
      },
    },
  } as unknown as BrowserWindow;
  limitAppZoomOnLoad(window);
  loaded();
  expect(level).toBe(4);
});
