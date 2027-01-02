/**
 * Captures a live Canvas showing in a window as a PDF or a full-page 2x PNG (#3406) and saves it
 * through the core's `OutputFiles`, with a 30-second cap so a page that hangs fails cleanly and
 * leaves nothing half-written on disk.
 */
import {
  app,
  BaseWindow,
  type IpcMainInvokeEvent,
  type WebContents,
  WebContentsView,
  webContents,
} from "electron";
import type { Core, Logger, SavedCanvasExport } from "../core";
import { TranslatableError } from "../core/errors";
import { systemRegion } from "../core/language";
import { FILES_CHANNELS } from "../shared/bridge";
import { canvasHostOf } from "../shared/canvases";
import { paperFor } from "../shared/printDocument";
import { canvasWebPreferences } from "./canvasPolicy";
import { handle } from "./ipc";

const EXPORT_TIMEOUT_MS = 30_000;
const PICTURE_SCALE = 2;
const MAX_PICTURE_PX = 16_384;
const MAX_PICTURE_CSS_PX = MAX_PICTURE_PX / PICTURE_SCALE;
const PICTURE_SETTLE_MS = 120;

function findGuest(sender: WebContents, host: string): WebContents | null {
  return (
    webContents
      .getAllWebContents()
      .find(
        (each) =>
          each.getType() === "webview" &&
          !each.isDestroyed() &&
          each.hostWebContents === sender &&
          canvasHostOf(each.getURL()) === host,
      ) ?? null
  );
}

function waitForLoad(contents: WebContents, signal: AbortSignal): Promise<void> {
  if (!contents.isLoadingMainFrame()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const clean = () => {
      contents.removeListener("did-finish-load", done);
      contents.removeListener("did-fail-load", failed);
      contents.removeListener("render-process-gone", gone);
      contents.removeListener("destroyed", gone);
      signal.removeEventListener("abort", aborted);
    };
    const done = () => {
      clean();
      resolve();
    };
    const failed = (_event: unknown, code: number) => {
      // -3 is ERR_ABORTED on an intermediate navigation; the frame settles on the next finish.
      if (code === -3) return;
      clean();
      reject(new TranslatableError({ key: "error.canvas.exportFailed" }));
    };
    const gone = () => {
      clean();
      reject(new TranslatableError({ key: "error.canvas.exportFailed" }));
    };
    const aborted = () => {
      clean();
      reject(new TranslatableError({ key: "error.canvas.exportTimeout" }));
    };
    contents.once("did-finish-load", done);
    contents.on("did-fail-load", failed);
    contents.once("render-process-gone", gone);
    contents.once("destroyed", gone);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

async function withCaptureDeadline<T>(
  guest: WebContents,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onGone: (() => void) | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TranslatableError({ key: "error.canvas.exportTimeout" }));
    }, EXPORT_TIMEOUT_MS);
    onGone = () => {
      controller.abort();
      reject(new TranslatableError({ key: "error.canvas.exportFailed" }));
    };
    guest.once("render-process-gone", onGone);
    guest.once("destroyed", onGone);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onGone && !guest.isDestroyed()) {
      guest.removeListener("render-process-gone", onGone);
      guest.removeListener("destroyed", onGone);
    }
  }
}

async function capturePdf(guest: WebContents): Promise<Uint8Array> {
  return withCaptureDeadline(guest, async (signal) => {
    await waitForLoad(guest, signal);
    if (signal.aborted || guest.isDestroyed()) {
      throw new TranslatableError({ key: "error.canvas.exportTimeout" });
    }
    const paper = paperFor(
      systemRegion(app.getLocaleCountryCode(), app.getPreferredSystemLanguages()),
    );
    const pdf = await guest.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: paper === "letter" ? "Letter" : "A4",
    });
    return new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  });
}

interface LayoutMetrics {
  cssContentSize?: { width: number; height: number };
  contentSize?: { width: number; height: number };
  cssLayoutViewport?: { clientWidth: number; clientHeight: number };
}

async function readGuestViewport(guest: WebContents): Promise<{ width: number; height: number }> {
  let attachedByUs = false;
  try {
    if (!guest.debugger.isAttached()) {
      guest.debugger.attach("1.3");
      attachedByUs = true;
    }
    const metrics = (await guest.debugger.sendCommand("Page.getLayoutMetrics")) as LayoutMetrics;
    const viewport = metrics.cssLayoutViewport;
    return {
      width: Math.max(320, Math.ceil(viewport?.clientWidth ?? 1000)),
      height: Math.max(240, Math.ceil(viewport?.clientHeight ?? 700)),
    };
  } finally {
    if (attachedByUs && !guest.isDestroyed() && guest.debugger.isAttached()) {
      try {
        guest.debugger.detach();
      } catch {
        // Guest closed while detaching.
      }
    }
  }
}

function guardHiddenCanvas(contents: WebContents): void {
  contents.setAudioMuted(true);
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-frame-navigate", (event) => {
    if (!event.isSameDocument) event.preventDefault();
  });
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

/**
 * Captures the whole Canvas page at 2x PNG using a hidden top-level `WebContentsView` under the
 * exact `canvasWebPreferences()` and `CANVAS_PARTITION` guards: Chromium's embedded `<webview>`
 * child-frame surface cannot expand for `captureBeyondViewport` (it tiles the viewport texture),
 * whereas a top-level view renders the entire page cleanly at 2x without scrollbars.
 */
async function capturePicture(
  guest: WebContents,
): Promise<{ bytes: Uint8Array; clipped: boolean }> {
  const hidden: { window: BaseWindow | null; contents: WebContents | null } = {
    window: null,
    contents: null,
  };
  try {
    return await withCaptureDeadline(guest, async (signal) => {
      await waitForLoad(guest, signal);
      if (signal.aborted || guest.isDestroyed()) {
        throw new TranslatableError({ key: "error.canvas.exportTimeout" });
      }
      const url = guest.getURL();
      const viewport = await readGuestViewport(guest);
      if (signal.aborted || guest.isDestroyed()) {
        throw new TranslatableError({ key: "error.canvas.exportTimeout" });
      }

      const win = new BaseWindow({
        show: false,
        width: viewport.width,
        height: viewport.height,
        useContentSize: true,
        enableLargerThanScreen: true,
      });
      hidden.window = win;
      const view = new WebContentsView({
        webPreferences: {
          ...canvasWebPreferences(),
          backgroundThrottling: false,
        },
      });
      win.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: viewport.width, height: viewport.height });
      const contents = view.webContents;
      hidden.contents = contents;
      guardHiddenCanvas(contents);

      await contents.loadURL(url);
      await new Promise((resolve) => setTimeout(resolve, PICTURE_SETTLE_MS));
      if (signal.aborted || contents.isDestroyed()) {
        throw new TranslatableError({ key: "error.canvas.exportTimeout" });
      }

      contents.debugger.attach("1.3");
      await contents.debugger.sendCommand("Emulation.setScrollbarsHidden", { hidden: true });
      const metrics = (await contents.debugger.sendCommand(
        "Page.getLayoutMetrics",
      )) as LayoutMetrics;
      const size = metrics.cssContentSize ?? metrics.contentSize;
      const rawWidth = Math.max(viewport.width, Math.ceil(size?.width ?? viewport.width));
      const rawHeight = Math.max(1, Math.ceil(size?.height ?? viewport.height));
      const width = Math.min(rawWidth, MAX_PICTURE_CSS_PX);
      const height = Math.min(rawHeight, MAX_PICTURE_CSS_PX);
      const clipped = rawHeight > MAX_PICTURE_CSS_PX || rawWidth > MAX_PICTURE_CSS_PX;

      await contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
        width,
        height: viewport.height,
        deviceScaleFactor: PICTURE_SCALE,
        mobile: false,
      });
      const shot = (await contents.debugger.sendCommand("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale: 1 },
      })) as { data: string };
      const buf = Buffer.from(shot.data, "base64");
      return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), clipped };
    });
  } finally {
    const { contents, window } = hidden;
    if (contents && !contents.isDestroyed()) {
      if (contents.debugger.isAttached()) {
        try {
          contents.debugger.detach();
        } catch {
          // Hidden view already detaching.
        }
      }
      contents.close();
    }
    if (window && !window.isDestroyed()) window.destroy();
  }
}

export function serveCanvasExports(
  core: Core,
  options: { log: Logger; trusted(event: IpcMainInvokeEvent): boolean },
): void {
  const resolveShowing = (event: IpcMainInvokeEvent, host: unknown) => {
    if (!options.trusted(event)) throw new Error("Refused a call from an unknown page.");
    const shown = typeof host === "string" ? core.canvasShowingFrame(host) : null;
    if (!shown || typeof host !== "string") {
      throw new TranslatableError({ key: "error.canvas.exportNotReady" });
    }
    const guest = findGuest(event.sender, host);
    if (!guest) throw new TranslatableError({ key: "error.canvas.exportNotReady" });
    return { shown, guest };
  };

  handle(
    FILES_CHANNELS.exportCanvasPdf,
    async (event, host: unknown): Promise<SavedCanvasExport> => {
      const { shown, guest } = resolveShowing(event, host);
      try {
        const bytes = await capturePdf(guest);
        return await core.saveCanvasExportFile(shown.canvasId, "pdf", bytes, {
          version: shown.version,
        });
      } catch (error) {
        options.log.warn("canvas.exportPdfFailed", {
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
  );

  handle(
    FILES_CHANNELS.exportCanvasPicture,
    async (event, host: unknown): Promise<SavedCanvasExport> => {
      const { shown, guest } = resolveShowing(event, host);
      try {
        const { bytes, clipped } = await capturePicture(guest);
        return await core.saveCanvasExportFile(shown.canvasId, "png", bytes, {
          version: shown.version,
          clipped,
        });
      } catch (error) {
        options.log.warn("canvas.exportPictureFailed", {
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
  );
}
