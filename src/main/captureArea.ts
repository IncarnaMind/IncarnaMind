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
 *
 * `webContents.beginFrameSubscription` + `webContents.invalidate()` cannot provide that guarantee
 * on Electron 44: `FrameSubscriber` starts a `viz::ClientFrameSinkVideoCapturer`, whose `Start()`
 * immediately runs `RefreshEntireSourceNow()` on the last already-activated (potentially stale)
 * Viz surface, and `webContents.invalidate()` on a non-OSR BrowserWindow only invalidates the host
 * OS window (`NSView setNeedsDisplay` / `Widget::SchedulePaintInRect`) without forcing Blink to
 * commit a new CompositorFrame.
 */
import { BrowserWindow, type NativeImage, nativeImage, type WebContents } from "electron";

/** Bound so an occluded or non-presenting window fails plainly instead of hanging (#1741). */
export const CAPTURE_PRESENT_TIMEOUT_MS = 5_000;

export interface CaptureAreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth?: number;
  viewportHeight?: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const finite = (each: unknown): each is number => typeof each === "number" && Number.isFinite(each);

/** Whether a value is a valid area rectangle in CSS pixels, with optional CSS viewport size (#118). */
export function isCaptureAreaRect(value: unknown): value is CaptureAreaRect {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, width, height, viewportWidth, viewportHeight } = value as Record<string, unknown>;
  if (!(finite(x) && finite(y) && finite(width) && finite(height) && width > 0 && height > 0)) {
    return false;
  }
  if (viewportWidth !== undefined && (!finite(viewportWidth) || viewportWidth <= 0)) return false;
  if (viewportHeight !== undefined && (!finite(viewportHeight) || viewportHeight <= 0))
    return false;
  return true;
}

/**
 * Maps a CSS-pixel `rect` inside a `viewport` into the integer pixel bounds of a captured `frame`,
 * clamping to the frame so edge rounding never produces an empty crop. Works identically across
 * 1x Linux, 2x Retina macOS, fractional Windows DPI, page zoom, and docked DevTools.
 */
export function cropRectForCapturedFrame(
  rect: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number },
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
  const scaleX = frame.width / viewport.width;
  const scaleY = frame.height / viewport.height;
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
  getContentSize(): number[];
}

export interface CaptureWebContentsLike {
  isDestroyed(): boolean;
  getZoomFactor(): number;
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

export interface CaptureAreaDeps {
  getWindow?: (contents: CaptureWebContentsLike) => CaptureWindowLike | null;
  fromBuffer?: (buffer: Buffer) => CaptureImageLike;
  timeoutMs?: number;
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

  if (contents.isDestroyed()) {
    throw new Error("The picture could not be taken because the window is closed.");
  }
  const win = getWindow(contents);
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) {
    throw new Error("The picture could not be taken while the window is hidden or minimised.");
  }

  const tools = contents.debugger;
  const wasAttached = tools.isAttached();
  if (!wasAttached) tools.attach("1.3");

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
      onDestroyed = () =>
        reject(new Error("The picture could not be taken because the window closed."));
      contents.once("destroyed", onDestroyed);
      timer = setTimeout(
        () =>
          reject(
            new Error("The picture could not be taken because the window did not paint in time."),
          ),
        timeoutMs,
      );
      command.then(resolve, reject);
    });

    if (
      typeof raw !== "object" ||
      raw === null ||
      typeof (raw as { data?: unknown }).data !== "string" ||
      (raw as { data: string }).data === ""
    ) {
      throw new Error("The picture could not be taken.");
    }

    const full = fromBuffer(Buffer.from((raw as { data: string }).data, "base64"));
    if (full.isEmpty()) throw new Error("The picture could not be taken.");

    const frame = full.getSize();
    let viewportWidth = rect.viewportWidth;
    let viewportHeight = rect.viewportHeight;
    if (viewportWidth === undefined || viewportHeight === undefined) {
      if (win.isDestroyed() || contents.isDestroyed()) {
        throw new Error("The picture could not be taken because the window closed.");
      }
      const [contentWidth = 0, contentHeight = 0] = win.getContentSize();
      const zoom = contents.getZoomFactor() || 1;
      viewportWidth = contentWidth / zoom;
      viewportHeight = contentHeight / zoom;
    }

    const crop = cropRectForCapturedFrame(
      rect,
      { width: viewportWidth, height: viewportHeight },
      frame,
    );
    if (!crop) throw new Error("The area came out empty.");

    const picture = full.crop(crop);
    if (picture.isEmpty()) throw new Error("The area came out empty.");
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
