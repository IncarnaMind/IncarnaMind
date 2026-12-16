/**
 * Main-side presented-frame area capture (src/main/captureArea.ts; #118, #1741):
 * - Requires CSS viewport dimensions and `devicePixelRatio` from the renderer (no window-size fallback).
 * - Maps CSS rectangles cleanly across 1x Linux, 2x Retina macOS, fractional Windows DPI combined
 *   with page zoom (zero integer-innerWidth drift), and docked DevTools viewports.
 * - Uses CDP `Page.captureScreenshot({ format: "png", fromSurface: true })` (no `clip`) so
 *   Chromium forces a redraw behind prior renderer DOM hides before copying the surface.
 * - Logs structured diagnostic events with context and returns plain `TranslatableError` messages
 *   in English and Simplified Chinese for hidden windows, timeouts, attach/CDP failures, and empty crops.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TranslatableError } from "../../src/core/errors";
import {
  type CaptureAreaRect,
  type CaptureImageLike,
  type CaptureLogger,
  type CaptureWebContentsLike,
  type CaptureWindowLike,
  capturePresentedArea,
  cropRectForCapturedFrame,
  isCaptureAreaRect,
  type PixelRect,
} from "../../src/main/captureArea";
import { translate } from "../../src/shared/i18n";

const rect = (overrides: Partial<CaptureAreaRect> = {}): CaptureAreaRect => ({
  x: 10,
  y: 10,
  width: 100,
  height: 100,
  viewportWidth: 1440,
  viewportHeight: 900,
  devicePixelRatio: 1,
  ...overrides,
});

function makeLogger() {
  const warns: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const exceptions: Array<{
    event: string;
    error: unknown;
    fields?: Record<string, unknown>;
  }> = [];
  const logger: CaptureLogger = {
    warn(event, fields) {
      warns.push({ event, fields: fields as Record<string, unknown> | undefined });
    },
    exception(event, error, fields) {
      exceptions.push({ event, error, fields: fields as Record<string, unknown> | undefined });
    },
  };
  return { logger, warns, exceptions };
}

function makeFakeImage(frame: { width: number; height: number }, empty = false) {
  const croppedRects: PixelRect[] = [];
  const makeNode = (
    size: { width: number; height: number },
    isEmpty: boolean,
  ): CaptureImageLike => ({
    isEmpty: () => isEmpty,
    getSize: () => size,
    crop(targetRect: PixelRect) {
      croppedRects.push(targetRect);
      const valid =
        !isEmpty &&
        targetRect.width > 0 &&
        targetRect.height > 0 &&
        targetRect.x >= 0 &&
        targetRect.y >= 0 &&
        targetRect.x + targetRect.width <= size.width &&
        targetRect.y + targetRect.height <= size.height;
      return makeNode({ width: targetRect.width, height: targetRect.height }, !valid);
    },
    toPNG: () => Buffer.from(`png:${size.width}x${size.height}`),
  });
  return { image: makeNode(frame, empty), croppedRects };
}

function makeFakeTarget(options?: {
  attached?: boolean;
  visible?: boolean;
  minimized?: boolean;
  attachError?: Error;
  sendCommand?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}) {
  let attached = options?.attached ?? false;
  let destroyed = false;
  const destroyListeners = new Set<() => void>();
  const events: string[] = [];
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];

  const contents: CaptureWebContentsLike = {
    isDestroyed: () => destroyed,
    once(_event, listener) {
      destroyListeners.add(listener);
    },
    off(_event, listener) {
      destroyListeners.delete(listener);
    },
    debugger: {
      isAttached: () => attached,
      attach(version) {
        if (options?.attachError) throw options.attachError;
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
  it("requires valid area coordinates, viewport dimensions, and devicePixelRatio", () => {
    expect(isCaptureAreaRect(rect({ devicePixelRatio: 1.375 }))).toBe(true);
    // Missing viewport or scale is refused rather than guessing from window content size.
    expect(isCaptureAreaRect({ x: 10, y: 20, width: 100, height: 50 })).toBe(false);
    expect(
      isCaptureAreaRect({
        x: 10,
        y: 20,
        width: 100,
        height: 50,
        viewportWidth: 1440,
        viewportHeight: 900,
      }),
    ).toBe(false);
    expect(isCaptureAreaRect(rect({ width: 0 }))).toBe(false);
    expect(isCaptureAreaRect(rect({ height: -1 }))).toBe(false);
    expect(isCaptureAreaRect(rect({ viewportWidth: 0 }))).toBe(false);
    expect(isCaptureAreaRect(rect({ viewportHeight: Number.NaN }))).toBe(false);
    expect(isCaptureAreaRect(rect({ devicePixelRatio: 0 }))).toBe(false);
    expect(isCaptureAreaRect(rect({ devicePixelRatio: Number.POSITIVE_INFINITY }))).toBe(false);
    expect(isCaptureAreaRect(null)).toBe(false);
  });

  // protects=cropping maps CSS pixels accurately to physical pixels across 1x Linux, 2x macOS Retina, 1.25x Windows DPI, fractional scale + page zoom, docked DevTools, and viewport edges (#1741); fails_when=high-DPI, fractional-DPI+zoom, or docked-viewport crops drift or clip wrongly
  it("maps CSS rects to frame pixels across 1x, 2x Retina, 1.25x Windows, and clamped edges", () => {
    // 1x Linux (1440x900)
    expect(
      cropRectForCapturedFrame(
        { x: 100.4, y: 50.6, width: 320.2, height: 180.4 },
        { width: 1440, height: 900, devicePixelRatio: 1 },
        { width: 1440, height: 900 },
      ),
    ).toEqual({ x: 100, y: 51, width: 321, height: 180 });

    // 2x Retina macOS (2880x1800 physical frame for 1440x900 CSS viewport)
    expect(
      cropRectForCapturedFrame(
        { x: 100, y: 50, width: 320, height: 180 },
        { width: 1440, height: 900, devicePixelRatio: 2 },
        { width: 2880, height: 1800 },
      ),
    ).toEqual({ x: 200, y: 100, width: 640, height: 360 });

    // 1.25x Windows DPI (1800x1125 physical frame for 1440x900 CSS viewport)
    expect(
      cropRectForCapturedFrame(
        { x: 100, y: 80, width: 400, height: 200 },
        { width: 1440, height: 900, devicePixelRatio: 1.25 },
        { width: 1800, height: 1125 },
      ),
    ).toEqual({ x: 125, y: 100, width: 500, height: 250 });

    // Edge clamping never overflows frame bounds; completely out-of-view returns null.
    expect(
      cropRectForCapturedFrame(
        { x: 1439.6, y: 899.6, width: 10, height: 10 },
        { width: 1440, height: 900, devicePixelRatio: 1 },
        { width: 1440, height: 900 },
      ),
    ).toEqual({ x: 1439, y: 899, width: 1, height: 1 });
    expect(
      cropRectForCapturedFrame(
        { x: 1450, y: 10, width: 50, height: 50 },
        { width: 1440, height: 900, devicePixelRatio: 1 },
        { width: 1440, height: 900 },
      ),
    ).toBeNull();
  });

  it("eliminates integer-innerWidth drift under fractional screen scale combined with page zoom", () => {
    // 1.25x display * 1.5x page zoom = 1.875 dpr; physical frame 1316x900 -> window.innerWidth floors to 701.
    // Dividing frame.width/innerWidth (1316/701 = 1.8773) drifted x=680 from 1275 to 1277 (2 device px off).
    expect(
      cropRectForCapturedFrame(
        { x: 680, y: 400, width: 18, height: 40 },
        { width: 701, height: 480, devicePixelRatio: 1.875 },
        { width: 1316, height: 900 },
      ),
    ).toEqual({ x: 1275, y: 750, width: 34, height: 75 });

    // 2.0x Retina * 1.1x page zoom = 2.2 dpr; physical frame 2501x1600 -> window.innerWidth floors to 1136.
    // Dividing frame.width/innerWidth (2501/1136 = 2.2016) drifted x=1100 from 2420 to 2422 (2 device px off).
    expect(
      cropRectForCapturedFrame(
        { x: 1100, y: 600, width: 20, height: 30 },
        { width: 1136, height: 727, devicePixelRatio: 2.2 },
        { width: 2501, height: 1600 },
      ),
    ).toEqual({ x: 2420, y: 1320, width: 44, height: 66 });

    // Sweep additional fractional scale * zoom combinations across the far side of the viewport.
    for (const [screenScale, pageZoom, frameWidth, frameHeight] of [
      [1.25, 1.1, 1800, 1125],
      [1.5, 0.9, 1920, 1080],
      [1.75, 1.25, 2240, 1400],
    ] as const) {
      const dpr = screenScale * pageZoom;
      const viewportWidth = Math.floor(frameWidth / dpr);
      const viewportHeight = Math.floor(frameHeight / dpr);
      const target = { x: viewportWidth - 40, y: viewportHeight - 30, width: 25, height: 20 };
      const crop = cropRectForCapturedFrame(
        target,
        { width: viewportWidth, height: viewportHeight, devicePixelRatio: dpr },
        { width: frameWidth, height: frameHeight },
      );
      expect(crop).toEqual({
        x: Math.round(target.x * dpr),
        y: Math.round(target.y * dpr),
        width: Math.round((target.x + target.width) * dpr) - Math.round(target.x * dpr),
        height: Math.round((target.y + target.height) * dpr) - Math.round(target.y * dpr),
      });
    }
  });

  it("maps coordinates inside a docked DevTools viewport at fractional scale and zoom", () => {
    // 1440x900 window with 420-DIP DevTools docked right -> 1020x900 DIP page viewport.
    // At 1.25x screen * 1.1x zoom (dpr 1.375): physical surface is 1275x1125, innerWidth is 927.
    expect(
      cropRectForCapturedFrame(
        { x: 800, y: 600, width: 100, height: 120 },
        { width: 927, height: 818, devicePixelRatio: 1.375 },
        { width: 1275, height: 1125 },
      ),
    ).toEqual({ x: 1100, y: 825, width: 138, height: 165 });

    // 1440x900 window with 300-DIP DevTools docked bottom -> 1440x600 DIP page viewport.
    // At 1.5x screen * 1.25x zoom (dpr 1.875): physical surface is 2160x900, innerHeight is 480.
    expect(
      cropRectForCapturedFrame(
        { x: 500, y: 400, width: 120, height: 60 },
        { width: 1152, height: 480, devicePixelRatio: 1.875 },
        { width: 2160, height: 900 },
      ),
    ).toEqual({ x: 938, y: 750, width: 225, height: 113 });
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
    const target = makeFakeTarget();
    const fake = makeFakeImage({ width: 2880, height: 1800 });

    const png = await capturePresentedArea(
      target.contents,
      rect({ x: 100, y: 50, width: 320, height: 180, devicePixelRatio: 2 }),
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

  it("reuses an already-attached debugger without detaching it", async () => {
    const target = makeFakeTarget({ attached: true });
    const fake = makeFakeImage({ width: 1440, height: 900 });

    await capturePresentedArea(target.contents, rect(), {
      getWindow: () => target.win,
      fromBuffer: () => fake.image,
    });

    expect(target.events).toEqual(["send:Page.captureScreenshot"]);
    expect(target.isAttached()).toBe(true);
  });

  // protects=a hidden or minimised window refuses capture with a localized actionable message without attaching the debugger (#1741); fails_when=hidden window hangs, leaks raw English, or skips structured logging
  it("refuses hidden or minimised windows with localized wording and logs context", async () => {
    const { logger, warns } = makeLogger();
    const hidden = makeFakeTarget({ visible: false });
    const hiddenError = await capturePresentedArea(hidden.contents, rect(), {
      getWindow: () => hidden.win,
      logger,
    }).catch((error: unknown) => error);
    expect(hiddenError).toBeInstanceOf(TranslatableError);
    expect((hiddenError as TranslatableError).wording).toEqual({
      key: "viewer.area.windowHidden",
    });
    expect(translate("zh-CN", "viewer.area.windowHidden")).toContain("隐藏或最小化");
    expect(hidden.events).toEqual([]);

    const minimised = makeFakeTarget({ visible: true, minimized: true });
    const minimisedError = await capturePresentedArea(minimised.contents, rect(), {
      getWindow: () => minimised.win,
      logger,
    }).catch((error: unknown) => error);
    expect(minimisedError).toBeInstanceOf(TranslatableError);
    expect((minimisedError as TranslatableError).wording).toEqual({
      key: "viewer.area.windowHidden",
    });
    expect(minimised.events).toEqual([]);
    expect(warns).toEqual([
      { event: "captureArea.windowHidden", fields: { visible: false, minimized: false } },
      { event: "captureArea.windowHidden", fields: { visible: true, minimized: true } },
    ]);
  });

  // protects=a debugger attach failure is logged with structured context and surfaced as a localized area failure without leaking raw Electron text (#1741); fails_when=raw English attach error leaks to caller or goes unlogged
  it("logs attach failures with context and throws localized viewer.area.failed without raw English", async () => {
    const { logger, exceptions } = makeLogger();
    const attachError = new Error("Debugger is already attached");
    const target = makeFakeTarget({ attachError });

    const caught = await capturePresentedArea(target.contents, rect(), {
      getWindow: () => target.win,
      logger,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(TranslatableError);
    expect((caught as TranslatableError).wording).toEqual({ key: "viewer.area.failed" });
    expect((caught as Error).message).not.toContain("Debugger");
    expect(exceptions).toEqual([
      {
        event: "captureArea.attachFailed",
        error: attachError,
        fields: { wasAttached: false },
      },
    ]);
  });

  // protects=a capture stall times out with a truthful localized message (never falsely claiming paint) and logs context while detaching the debugger (#1741); fails_when=timeout falsely claims paint stall, hangs, leaks debugger, or logs a spurious commandFailed after detach
  it("times out with truthful localized wording, logs context once, and detaches debugger", async () => {
    const { logger, warns, exceptions } = makeLogger();
    let rejectStuck: ((error: Error) => void) | undefined;
    const target = makeFakeTarget({
      sendCommand: () =>
        new Promise((_resolve, reject) => {
          rejectStuck = reject;
        }),
    });

    const pending = capturePresentedArea(target.contents, rect(), {
      getWindow: () => target.win,
      timeoutMs: 2_000,
      logger,
    }).catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(2_000);
    const caught = await pending;
    expect(caught).toBeInstanceOf(TranslatableError);
    expect((caught as TranslatableError).wording).toEqual({ key: "viewer.area.timedOut" });
    expect((caught as Error).message).not.toMatch(/paint/i);
    expect(translate("zh-CN", "viewer.area.timedOut")).toBe("截取图片超时，请重试。");
    expect(target.events).toEqual(["attach:1.3", "send:Page.captureScreenshot", "detach"]);
    expect(target.isAttached()).toBe(false);
    expect(target.pendingDestroyListeners()).toBe(0);
    expect(warns).toEqual([
      {
        event: "captureArea.timedOut",
        fields: { timeoutMs: 2_000, wasAttached: false, visible: true, minimized: false },
      },
    ]);

    // Late rejection after detach must not trigger an unhandled rejection or a second log entry.
    rejectStuck?.(new Error("Debugger detached"));
    await Promise.resolve();
    expect(exceptions).toEqual([]);
  });

  it("logs CDP command failures and empty crops with context and localized wording", async () => {
    const { logger, warns, exceptions } = makeLogger();
    const cdpError = new Error("Protocol error (Page.captureScreenshot): Target closed");
    const failing = makeFakeTarget({ sendCommand: () => Promise.reject(cdpError) });
    const caught = await capturePresentedArea(failing.contents, rect(), {
      getWindow: () => failing.win,
      logger,
    }).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(TranslatableError);
    expect((caught as TranslatableError).wording).toEqual({ key: "viewer.area.failed" });
    expect((caught as Error).message).not.toContain("Protocol error");
    expect(exceptions).toEqual([
      { event: "captureArea.commandFailed", error: cdpError, fields: { wasAttached: false } },
    ]);

    const outOfViewTarget = makeFakeTarget();
    const fake = makeFakeImage({ width: 1440, height: 900 });
    const outOfView = await capturePresentedArea(
      outOfViewTarget.contents,
      rect({ x: 2000, y: 10 }),
      { getWindow: () => outOfViewTarget.win, fromBuffer: () => fake.image, logger },
    ).catch((error: unknown) => error);
    expect(outOfView).toBeInstanceOf(TranslatableError);
    expect((outOfView as TranslatableError).wording).toEqual({ key: "viewer.area.outOfView" });
    expect(warns).toEqual([
      {
        event: "captureArea.emptyCrop",
        fields: {
          rectWidth: 100,
          rectHeight: 100,
          viewportWidth: 1440,
          viewportHeight: 900,
          frameWidth: 1440,
          frameHeight: 900,
        },
      },
    ]);
  });

  it("rejects immediately if the window closes mid-capture and cleans up timers", async () => {
    const { logger, warns } = makeLogger();
    const target = makeFakeTarget({
      sendCommand: () => new Promise(() => undefined),
    });

    const pending = capturePresentedArea(target.contents, rect(), {
      getWindow: () => target.win,
      timeoutMs: 5_000,
      logger,
    }).catch((error: unknown) => error);

    await Promise.resolve();
    expect(target.events).toEqual(["attach:1.3", "send:Page.captureScreenshot"]);
    target.destroy();
    const caught = await pending;
    expect(caught).toBeInstanceOf(TranslatableError);
    expect((caught as TranslatableError).wording).toEqual({ key: "viewer.area.failed" });
    expect(warns).toEqual([{ event: "captureArea.windowClosed", fields: { stage: "during" } }]);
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

    const first = capturePresentedArea(target.contents, rect({ x: 0, y: 0 }), deps);
    const second = capturePresentedArea(
      target.contents,
      rect({ x: 10, y: 10, width: 200, height: 200 }),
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
