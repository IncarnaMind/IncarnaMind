/**
 * Captures a rectangular area of a visible BrowserWindow after the renderer's latest DOM mutations
 * (such as hiding a hover button or selection border) have been painted, committed, and activated
 * on the Viz compositor surface (#118, #1741).
 *
 * Uses CDP `Page.captureScreenshot({ format: "png", fromSurface: true })` (with no `clip` so
 * Chromium neither resizes the viewport nor toggles device emulation) and crops in main. Inside
 * Chromium, `PageHandler::CaptureScreenshot` calls `RenderWidgetHostImpl::GetSnapshotFromBrowser`,
 * which issues `blink_widget_->ForceRedraw` in order behind prior renderer mutations and waits for
 * the resulting surface to activate before calling `CopyFromSurface`.
 */
import { BrowserWindow, type NativeImage, nativeImage, type WebContents } from "electron";
import { TranslatableError } from "../core/errors";
import type { FileLogger } from "./log";

/** Bound so an occluded or unresponsive capture fails plainly instead of hanging (#1741). */
export const CAPTURE_PRESENT_TIMEOUT_MS = 5_000;

export interface CaptureAreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const finite = (each: unknown): each is number => typeof each === "number" && Number.isFinite(each);

/** Whether a value is a valid area rectangle in CSS pixels with viewport size and scale (#118, #1741). */
export function isCaptureAreaRect(value: unknown): value is CaptureAreaRect {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, width, height, viewportWidth, viewportHeight, devicePixelRatio } = value as Record<
    string,
    unknown
  >;
  return (
    finite(x) &&
    finite(y) &&
    finite(width) &&
    finite(height) &&
    width > 0 &&
    height > 0 &&
    finite(viewportWidth) &&
    viewportWidth > 0 &&
    finite(viewportHeight) &&
    viewportHeight > 0 &&
    finite(devicePixelRatio) &&
    devicePixelRatio > 0
  );
}

/**
 * Maps a CSS-pixel `rect` inside a `viewport` into the integer pixel bounds of a captured `frame`,
 * clamping to the frame so edge rounding never produces an empty crop. Uses `devicePixelRatio`
 * directly when it matches the frame within one CSS pixel so integer-rounded `innerWidth`/
 * `innerHeight` never drifts across fractional screen scales, page zoom, or docked DevTools (#1741).
 */
export function cropRectForCapturedFrame(
  rect: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number; devicePixelRatio?: number },
  frame: { width: number; height: number },
): PixelRect | null {
  if (
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    frame.width <= 0 ||
    frame.height <= 0 ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return null;
  }
  const rectRight = rect.x + rect.width;
  const rectBottom = rect.y + rect.height;
  if (rectRight <= 0 || rectBottom <= 0 || rect.x >= viewport.width || rect.y >= viewport.height) {
    return null;
  }
  const dpr = viewport.devicePixelRatio;
  const useDpr =
    dpr !== undefined &&
    finite(dpr) &&
    dpr > 0 &&
    Math.abs(frame.width / dpr - viewport.width) <= 1 &&
    Math.abs(frame.height / dpr - viewport.height) <= 1;
  const scaleX = useDpr ? dpr : frame.width / viewport.width;
  const scaleY = useDpr ? dpr : frame.height / viewport.height;
  const x = Math.max(0, Math.min(frame.width - 1, Math.round(rect.x * scaleX)));
  const y = Math.max(0, Math.min(frame.height - 1, Math.round(rect.y * scaleY)));
  const right = Math.max(x + 1, Math.min(frame.width, Math.round(rectRight * scaleX)));
  const bottom = Math.max(y + 1, Math.min(frame.height, Math.round(rectBottom * scaleY)));
  return { x, y, width: right - x, height: bottom - y };
}

export interface CaptureWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
}

export interface CaptureWebContentsLike {
  isDestroyed(): boolean;
  once(event: "destroyed", listener: () => void): void;
  off(event: "destroyed", listener: () => void): void;
  debugger: {
    isAttached(): boolean;
    attach(protocolVersion?: string): void;
    detach(): void;
    sendCommand(method: string, commandParams?: Record<string, unknown>): Promise<unknown>;
  };
}

export interface CaptureImageLike {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  crop(rect: PixelRect): CaptureImageLike;
  toPNG(): Buffer;
}

export type CaptureLogger = Pick<FileLogger, "warn" | "exception">;

export interface CaptureAreaDeps {
  getWindow?: (contents: CaptureWebContentsLike) => CaptureWindowLike | null;
  fromBuffer?: (buffer: Buffer) => CaptureImageLike;
  timeoutMs?: number;
  logger?: CaptureLogger;
}

const pendingByContents = new WeakMap<CaptureWebContentsLike, Promise<unknown>>();

function serializeFor<T>(contents: CaptureWebContentsLike, run: () => Promise<T>): Promise<T> {
  const previous = pendingByContents.get(contents) ?? Promise.resolve();
  const next = previous.then(run, run);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  pendingByContents.set(contents, tail);
  return next;
}

const defaultGetWindow = (contents: CaptureWebContentsLike): CaptureWindowLike | null =>
  BrowserWindow.fromWebContents(contents as unknown as WebContents);

const defaultFromBuffer = (buffer: Buffer): CaptureImageLike =>
  nativeImage.createFromBuffer(buffer) as unknown as NativeImage;

async function takeFreshPng(
  contents: CaptureWebContentsLike,
  rect: CaptureAreaRect,
  deps: CaptureAreaDeps,
): Promise<Buffer> {
  const getWindow = deps.getWindow ?? defaultGetWindow;
  const fromBuffer = deps.fromBuffer ?? defaultFromBuffer;
  const timeoutMs = deps.timeoutMs ?? CAPTURE_PRESENT_TIMEOUT_MS;
  const { logger } = deps;

  if (contents.isDestroyed()) {
    logger?.warn("captureArea.windowClosed", { stage: "before" });
    throw new TranslatableError({ key: "viewer.area.failed" });
  }
  const win = getWindow(contents);
  if (!win || win.isDestroyed()) {
    logger?.warn("captureArea.windowClosed", { stage: "before", hasWindow: Boolean(win) });
    throw new TranslatableError({ key: "viewer.area.failed" });
  }
  if (!win.isVisible() || win.isMinimized()) {
    logger?.warn("captureArea.windowHidden", {
      visible: win.isVisible(),
      minimized: win.isMinimized(),
    });
    throw new TranslatableError({ key: "viewer.area.windowHidden" });
  }

  const tools = contents.debugger;
  const wasAttached = tools.isAttached();
  if (!wasAttached) {
    try {
      tools.attach("1.3");
    } catch (error) {
      logger?.exception("captureArea.attachFailed", error, { wasAttached });
      throw new TranslatableError({ key: "viewer.area.failed" });
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onDestroyed: (() => void) | undefined;
  try {
    const command = tools.sendCommand("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    // Silence late rejection if the timeout/destroy branch wins and detaches the debugger.
    command.catch(() => undefined);

    const raw = await new Promise<unknown>((resolve, reject) => {
      let settled = false;
      onDestroyed = () => {
        if (settled) return;
        settled = true;
        logger?.warn("captureArea.windowClosed", { stage: "during" });
        reject(new TranslatableError({ key: "viewer.area.failed" }));
      };
      contents.once("destroyed", onDestroyed);
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const closed = win.isDestroyed();
        logger?.warn("captureArea.timedOut", {
          timeoutMs,
          wasAttached,
          visible: !closed && win.isVisible(),
          minimized: !closed && win.isMinimized(),
        });
        reject(new TranslatableError({ key: "viewer.area.timedOut" }));
      }, timeoutMs);
      command.then(
        (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          logger?.exception("captureArea.commandFailed", error, { wasAttached });
          reject(new TranslatableError({ key: "viewer.area.failed" }));
        },
      );
    });

    const data =
      typeof raw === "object" &&
      raw !== null &&
      typeof (raw as { data?: unknown }).data === "string"
        ? (raw as { data: string }).data
        : "";
    if (data === "") {
      logger?.warn("captureArea.emptyFrame", { hasData: false });
      throw new TranslatableError({ key: "viewer.area.failed" });
    }

    const full = fromBuffer(Buffer.from(data, "base64"));
    if (full.isEmpty()) {
      logger?.warn("captureArea.emptyFrame", { hasData: true });
      throw new TranslatableError({ key: "viewer.area.failed" });
    }

    const frame = full.getSize();
    const crop = cropRectForCapturedFrame(
      rect,
      {
        width: rect.viewportWidth,
        height: rect.viewportHeight,
        devicePixelRatio: rect.devicePixelRatio,
      },
      frame,
    );
    if (!crop) {
      logger?.warn("captureArea.emptyCrop", {
        rectWidth: Math.round(rect.width),
        rectHeight: Math.round(rect.height),
        viewportWidth: rect.viewportWidth,
        viewportHeight: rect.viewportHeight,
        frameWidth: frame.width,
        frameHeight: frame.height,
      });
      throw new TranslatableError({ key: "viewer.area.outOfView" });
    }

    const picture = full.crop(crop);
    if (picture.isEmpty()) {
      logger?.warn("captureArea.emptyCrop", {
        rectWidth: crop.width,
        rectHeight: crop.height,
        frameWidth: frame.width,
        frameHeight: frame.height,
      });
      throw new TranslatableError({ key: "viewer.area.outOfView" });
    }
    return picture.toPNG();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onDestroyed && !contents.isDestroyed()) contents.off("destroyed", onDestroyed);
    if (!wasAttached && !contents.isDestroyed() && tools.isAttached()) {
      try {
        tools.detach();
      } catch {
        // Already detached when the target closed.
      }
    }
  }
}

/**
 * Captures `rect` from the next presented surface of `contents` without using a timed wait or
 * falling back to a stale surface (#1741).
 */
export function capturePresentedArea(
  contents: CaptureWebContentsLike,
  rect: CaptureAreaRect,
  deps: CaptureAreaDeps = {},
): Promise<Buffer> {
  return serializeFor(contents, () => takeFreshPng(contents, rect, deps));
}
