/**
 * Main-side presented-frame area capture (src/main/captureArea.ts; #118, #1741):
 * - Maps CSS rectangles cleanly across 1x Linux, 2x Retina macOS, fractional Windows DPI,
 *   page zoom, and docked DevTools viewports.
 * - Uses CDP `Page.captureScreenshot({ format: "png", fromSurface: true })` (no `clip`) so
 *   Chromium forces a redraw behind prior renderer DOM hides before copying the surface.
 * - Fails plainly on hidden/minimized windows or presentation timeouts without capturing a stale
 *   frame, and always detaches the debugger when it attached it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CaptureImageLike,
  type CaptureWebContentsLike,
  type CaptureWindowLike,
  capturePresentedArea,
  cropRectForCapturedFrame,
  isCaptureAreaRect,
  type PixelRect,
} from "../../src/main/captureArea";

function makeFakeImage(frame: { width: number; height: number }, empty = false) {
  const croppedRects: PixelRect[] = [];
  const makeNode = (
    size: { width: number; height: number },
    isEmpty: boolean,
  ): CaptureImageLike => ({
    isEmpty: () => isEmpty,
    getSize: () => size,
    crop(rect: PixelRect) {
      croppedRects.push(rect);
      const valid =
        !isEmpty &&
        rect.width > 0 &&
        rect.height > 0 &&
        rect.x >= 0 &&
        rect.y >= 0 &&
        rect.x + rect.width <= size.width &&
        rect.y + rect.height <= size.height;
      return makeNode({ width: rect.width, height: rect.height }, !valid);
    },
    toPNG: () => Buffer.from(`png:${size.width}x${size.height}`),
  });
  return { image: makeNode(frame, empty), croppedRects };
}

function makeFakeTarget(options?: {
  attached?: boolean;
  visible?: boolean;
  minimized?: boolean;
  contentSize?: [number, number];
  zoomFactor?: number;
  sendCommand?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}) {
  let attached = options?.attached ?? false;
  let destroyed = false;
  const destroyListeners = new Set<() => void>();
  const events: string[] = [];
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];

  const contents: CaptureWebContentsLike = {
    isDestroyed: () => destroyed,
    getZoomFactor: () => options?.zoomFactor ?? 1,
    once(_event, listener) {
      destroyListeners.add(listener);
    },
    off(_event, listener) {
      destroyListeners.delete(listener);
    },
    debugger: {
      isAttached: () => attached,
      attach(version) {
        if (attached) throw new Error("Debugger is already attached");
        events.push(`attach:${version ?? ""}`);
        attached = true;
      },
      detach() {
        events.push("detach");
        attached = false;
      },
      async sendCommand(method, params) {
        events.push(`send:${method}`);
        calls.push({ method, params });
        if (options?.sendCommand) return options.sendCommand(method, params);
        return { data: Buffer.from("fake-full-png").toString("base64") };
      },
    },
  };

  const win: CaptureWindowLike = {
    isDestroyed: () => destroyed,
    isVisible: () => options?.visible ?? true,
    isMinimized: () => options?.minimized ?? false,
    getContentSize: () => options?.contentSize ?? [1440, 900],
  };

  return {
    contents,
    win,
    events,
    calls,
    isAttached: () => attached,
    pendingDestroyListeners: () => destroyListeners.size,
    destroy() {
      destroyed = true;
      for (const listener of [...destroyListeners]) {
        destroyListeners.delete(listener);
        listener();
      }
    },
  };
}

describe("isCaptureAreaRect and cropRectForCapturedFrame (#1741)", () => {
  it("validates area rectangles and optional viewport dimensions", () => {
    expect(isCaptureAreaRect({ x: 10, y: 20, width: 100, height: 50 })).toBe(true);
    expect(
      isCaptureAreaRect({
        x: 10,
        y: 20,
        width: 100,
        height: 50,
        viewportWidth: 1440,
        viewportHeight: 900,
      }),
    ).toBe(true);
    expect(isCaptureAreaRect({ x: 0, y: 0, width: 0, height: 50 })).toBe(false);
    expect(isCaptureAreaRect({ x: 0, y: 0, width: 50, height: -1 })).toBe(false);
    expect(isCaptureAreaRect({ x: 0, y: 0, width: 50, height: 50, viewportWidth: 0 })).toBe(false);
    expect(isCaptureAreaRect({ x: Number.NaN, y: 0, width: 50, height: 50 })).toBe(false);
    expect(isCaptureAreaRect(null)).toBe(false);
  });

  // protects=cropping maps CSS pixels accurately to physical pixels across 1x Linux, 2x macOS Retina, 1.25x Windows DPI, page zoom, docked DevTools, and viewport edges (#1741); fails_when=high-DPI or fractional-DPI crops shift or clip wrongly
  it("maps CSS rects to frame pixels across 1x, 2x Retina, 1.25x Windows, and clamped edges", () => {
    // 1x Linux (1440x900)
    expect(
      cropRectForCapturedFrame(
        { x: 100.4, y: 50.6, width: 320.2, height: 180.4 },
        { width: 1440, height: 900 },
        { width: 1440, height: 900 },
      ),
    ).toEqual({ x: 100, y: 51, width: 321, height: 180 });

    // 2x Retina macOS (2880x1800 physical frame for 1440x900 CSS viewport)
    expect(
      cropRectForCapturedFrame(
        { x: 100, y: 50, width: 320, height: 180 },
        { width: 1440, height: 900 },
        { width: 2880, height: 1800 },
      ),
    ).toEqual({ x: 200, y: 100, width: 640, height: 360 });

    // 1.25x Windows DPI (1800x1125 physical frame for 1440x900 CSS viewport)
    expect(
      cropRectForCapturedFrame(
        { x: 100, y: 80, width: 400, height: 200 },
        { width: 1440, height: 900 },
        { width: 1800, height: 1125 },
      ),
    ).toEqual({ x: 125, y: 100, width: 500, height: 250 });

    // Edge clamping never overflows frame bounds; completely out-of-view returns null.
    expect(
      cropRectForCapturedFrame(
        { x: 1439.6, y: 899.6, width: 10, height: 10 },
        { width: 1440, height: 900 },
        { width: 1440, height: 900 },
      ),
    ).toEqual({ x: 1439, y: 899, width: 1, height: 1 });
    expect(
      cropRectForCapturedFrame(
        { x: 1450, y: 10, width: 50, height: 50 },
        { width: 1440, height: 900 },
        { width: 1440, height: 900 },
      ),
    ).toBeNull();
  });
});

describe("capturePresentedArea (#1741)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // protects=capturePresentedArea forces a fresh presented surface via Page.captureScreenshot (no clip), crops at device scale, and detaches the debugger afterwards (#1741); fails_when=debugger stays attached, clip mutates viewport, or Retina crop uses 1x coordinates
  it("captures from surface without clip, crops at 2x Retina scale, and detaches debugger", async () => {
    const target = makeFakeTarget({ contentSize: [1440, 900] });
    const fake = makeFakeImage({ width: 2880, height: 1800 });

    const png = await capturePresentedArea(
      target.contents,
      { x: 100, y: 50, width: 320, height: 180, viewportWidth: 1440, viewportHeight: 900 },
      { getWindow: () => target.win, fromBuffer: () => fake.image },
    );

    expect(target.events).toEqual(["attach:1.3", "send:Page.captureScreenshot", "detach"]);
    expect(target.calls).toEqual([
      { method: "Page.captureScreenshot", params: { format: "png", fromSurface: true } },
    ]);
    expect(fake.croppedRects).toEqual([{ x: 200, y: 100, width: 640, height: 360 }]);
    expect(png.toString("utf8")).toBe("png:640x360");
    expect(target.isAttached()).toBe(false);
    expect(target.pendingDestroyListeners()).toBe(0);
  });

  it("derives CSS viewport from contentSize and zoomFactor when viewport is omitted", async () => {
    const target = makeFakeTarget({ contentSize: [1440, 900], zoomFactor: 1.25 });
    const fake = makeFakeImage({ width: 2880, height: 1800 });

    await capturePresentedArea(
      target.contents,
      { x: 100, y: 50, width: 200, height: 100 },
      { getWindow: () => target.win, fromBuffer: () => fake.image },
    );

    // 1440 / 1.25 = 1152 CSS px -> scaleX = 2880 / 1152 = 2.5
    expect(fake.croppedRects).toEqual([{ x: 250, y: 125, width: 500, height: 250 }]);
  });

  it("reuses an already-attached debugger without detaching it", async () => {
    const target = makeFakeTarget({ attached: true });
    const fake = makeFakeImage({ width: 1440, height: 900 });

    await capturePresentedArea(
      target.contents,
      { x: 10, y: 10, width: 100, height: 100 },
      { getWindow: () => target.win, fromBuffer: () => fake.image },
    );

    expect(target.events).toEqual(["send:Page.captureScreenshot"]);
    expect(target.isAttached()).toBe(true);
  });

  // protects=a hidden or minimised window refuses capture plainly without attaching the debugger or returning a stale frame (#1741); fails_when=hidden window hangs or crashes in CDP capture
  it("refuses hidden or minimised windows plainly without attaching the debugger", async () => {
    const hidden = makeFakeTarget({ visible: false });
    await expect(
      capturePresentedArea(
        hidden.contents,
        { x: 10, y: 10, width: 100, height: 100 },
        { getWindow: () => hidden.win },
      ),
    ).rejects.toThrow(/hidden or minimised/i);
    expect(hidden.events).toEqual([]);

    const minimised = makeFakeTarget({ visible: true, minimized: true });
    await expect(
      capturePresentedArea(
        minimised.contents,
        { x: 10, y: 10, width: 100, height: 100 },
        { getWindow: () => minimised.win },
      ),
    ).rejects.toThrow(/hidden or minimised/i);
    expect(minimised.events).toEqual([]);
  });

  // protects=an occluded window that never presents times out at the bound, says plainly the picture could not be taken, never falls back to a stale surface, and detaches the debugger (#1741); fails_when=capture hangs indefinitely or leaks an attached debugger
  it("times out cleanly when the window never paints and detaches the debugger", async () => {
    let rejectStuck: ((error: Error) => void) | undefined;
    const target = makeFakeTarget({
      sendCommand: () =>
        new Promise((_resolve, reject) => {
          rejectStuck = reject;
        }),
    });

    const pending = capturePresentedArea(
      target.contents,
      { x: 10, y: 10, width: 100, height: 100 },
      { getWindow: () => target.win, timeoutMs: 2_000 },
    );
    const assertion = expect(pending).rejects.toThrow(/did not paint in time/i);

    await vi.advanceTimersByTimeAsync(2_000);
    await assertion;
    expect(target.events).toEqual(["attach:1.3", "send:Page.captureScreenshot", "detach"]);
    expect(target.isAttached()).toBe(false);
    expect(target.pendingDestroyListeners()).toBe(0);

    // Late rejection after detach must not trigger an unhandled rejection.
    rejectStuck?.(new Error("Debugger detached"));
    await Promise.resolve();
  });

  it("rejects immediately if the window closes mid-capture and cleans up timers", async () => {
    const target = makeFakeTarget({
      sendCommand: () => new Promise(() => undefined),
    });

    const pending = capturePresentedArea(
      target.contents,
      { x: 10, y: 10, width: 100, height: 100 },
      { getWindow: () => target.win, timeoutMs: 5_000 },
    );
    const assertion = expect(pending).rejects.toThrow(/window closed/i);

    // Let serializeFor enter sendCommand so destroy happens mid-capture.
    await Promise.resolve();
    expect(target.events).toEqual(["attach:1.3", "send:Page.captureScreenshot"]);
    target.destroy();
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("serializes concurrent captures on the same WebContents so attach/detach never collide", async () => {
    const resolvers: Array<() => void> = [];
    const target = makeFakeTarget({
      sendCommand: () =>
        new Promise((resolve) => {
          resolvers.push(() => resolve({ data: Buffer.from("ok").toString("base64") }));
        }),
    });
    const fake = makeFakeImage({ width: 1440, height: 900 });
    const deps = { getWindow: () => target.win, fromBuffer: () => fake.image };

    const first = capturePresentedArea(
      target.contents,
      { x: 0, y: 0, width: 100, height: 100 },
      deps,
    );
    const second = capturePresentedArea(
      target.contents,
      { x: 10, y: 10, width: 200, height: 200 },
      deps,
    );

    await Promise.resolve();
    expect(resolvers).toHaveLength(1);
    resolvers[0]?.();
    await first;

    await Promise.resolve();
    expect(resolvers).toHaveLength(2);
    resolvers[1]?.();
    await second;

    expect(target.events).toEqual([
      "attach:1.3",
      "send:Page.captureScreenshot",
      "detach",
      "attach:1.3",
      "send:Page.captureScreenshot",
      "detach",
    ]);
  });
});
