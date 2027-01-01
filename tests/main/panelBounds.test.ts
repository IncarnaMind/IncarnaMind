import { describe, expect, test } from "vitest";
import {
  createPanelSizer,
  fitPanelWindow,
  initialPanelBounds,
  type PanelRect,
  parsePanelSize,
  syncPanelZoom,
  zoomedPanelBounds,
} from "../../src/main/meetings/panelBounds";

const SCREEN: PanelRect = { x: 0, y: 0, width: 1366, height: 768 };

describe("call window bounds across zoom factors", () => {
  test("scales CSS size by zoom factor while keeping the right edge pinned", () => {
    const at100: PanelRect = { x: 934, y: 24, width: 408, height: 240 };
    const at150 = zoomedPanelBounds({ width: 408, height: 240 }, 1.5, at100, SCREEN);
    expect(at150).toEqual({ x: 730, y: 24, width: 612, height: 360 });
    expect(at150.x + at150.width).toBe(at100.x + at100.width);

    const at80 = zoomedPanelBounds({ width: 408, height: 240 }, 0.8, at150, SCREEN);
    expect(at80).toEqual({ x: 1015, y: 24, width: 327, height: 192 });
    expect(at80.x + at80.width).toBe(at100.x + at100.width);

    const back = zoomedPanelBounds({ width: 408, height: 240 }, 1, at80, SCREEN);
    expect(back).toEqual(at100);
  });

  test("clamps zoomed size and position inside a smaller or offset display work area", () => {
    const small: PanelRect = { x: 100, y: 50, width: 500, height: 300 };
    const current: PanelRect = { x: 120, y: 60, width: 408, height: 240 };
    const clamped = zoomedPanelBounds({ width: 408, height: 240 }, 1.5, current, small);
    expect(clamped).toEqual({ x: 100, y: 50, width: 500, height: 300 });

    const leftEdge = zoomedPanelBounds(
      { width: 408, height: 240 },
      1.5,
      { x: 120, y: 60, width: 408, height: 240 },
      { x: 100, y: 50, width: 1000, height: 700 },
    );
    expect(leftEdge).toEqual({ x: 100, y: 60, width: 612, height: 360 });
  });

  test("initialPanelBounds scales from the display margin or a saved corner", () => {
    const fresh = initialPanelBounds({ width: 408, height: 320 }, 1.5, null, SCREEN, 24);
    expect(fresh).toEqual({ x: 730, y: 24, width: 612, height: 480 });
    expect(fresh.x + fresh.width).toBe(SCREEN.width - 24);

    const remembered = initialPanelBounds(
      { width: 408, height: 320 },
      0.8,
      { right: 1200, top: 80 },
      SCREEN,
      24,
    );
    expect(remembered).toEqual({ x: 873, y: 80, width: 327, height: 256 });
    expect(remembered.x + remembered.width).toBe(1200);
  });

  test("fitPanelWindow updates when zoom changes even with the same CSS size, and skips no-ops", () => {
    let bounds: PanelRect = { x: 934, y: 24, width: 408, height: 240 };
    let zoom = 1;
    const calls: PanelRect[] = [];
    const win = {
      getBounds: () => bounds,
      setBounds: (next: PanelRect) => {
        calls.push(next);
        bounds = next;
      },
      webContents: { getZoomFactor: () => zoom },
    };

    fitPanelWindow(win, { width: 408, height: 240 }, SCREEN);
    expect(calls).toHaveLength(0);

    zoom = 1.5;
    fitPanelWindow(win, { width: 408, height: 240 }, SCREEN);
    expect(calls).toEqual([{ x: 730, y: 24, width: 612, height: 360 }]);

    zoom = 1;
    fitPanelWindow(win, { width: 408, height: 240 }, SCREEN);
    expect(bounds).toEqual({ x: 934, y: 24, width: 408, height: 240 });
  });

  test("guards invalid zoom factors and panel sizes", () => {
    const at100: PanelRect = { x: 934, y: 24, width: 408, height: 240 };
    expect(zoomedPanelBounds({ width: 408, height: 240 }, 0, at100, SCREEN)).toEqual(at100);
    expect(zoomedPanelBounds({ width: 408, height: 240 }, Number.NaN, at100, SCREEN)).toEqual(
      at100,
    );
    expect(parsePanelSize(408, 240)).toEqual({ width: 408, height: 240 });
    expect(parsePanelSize(0, 240)).toBeNull();
    expect(parsePanelSize(Number.NaN, 240)).toBeNull();
    expect(parsePanelSize("408", 240)).toBeNull();
  });

  test("syncPanelZoom applies a new zoom level and resizes the panel when a CSS size is known", () => {
    let bounds: PanelRect = { x: 934, y: 24, width: 408, height: 240 };
    let level = 0;
    const win = {
      isDestroyed: () => false,
      getBounds: () => bounds,
      setBounds: (next: PanelRect) => {
        bounds = next;
      },
      webContents: {
        getZoomFactor: () => 1.2 ** level,
        getZoomLevel: () => level,
        setZoomLevel: (next: number) => {
          level = next;
        },
      },
    };
    syncPanelZoom(win, 2, { width: 408, height: 240 }, () => SCREEN);
    expect(level).toBe(2);
    expect(bounds.width).toBe(Math.ceil(408 * 1.44));
    expect(bounds.x + bounds.width).toBe(934 + 408);
  });

  test("createPanelSizer keeps a saved corner on a second display instead of clamping to the app window's display", () => {
    const displayA: PanelRect = { x: 0, y: 0, width: 1440, height: 900 };
    const displayB: PanelRect = { x: 1440, y: 0, width: 1440, height: 900 };
    const sizer = createPanelSizer({
      frontWindow: () => ({
        getBounds: () => ({ x: 100, y: 100, width: 1200, height: 800 }),
        setBounds: () => undefined,
        webContents: { getZoomFactor: () => 1 },
      }),
      workAreaOf: (rect) => (rect.x >= 1440 ? displayB : displayA),
      cursorWorkArea: () => displayA,
      margin: 24,
    });
    const placed = sizer.place(408, 320, { right: 2800, top: 40 });
    expect(placed).toEqual({ x: 2392, y: 40, width: 408, height: 320 });
  });
});
