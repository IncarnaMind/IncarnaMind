/**
 * Captures a live Canvas showing in a window as a PDF or a full-page 2x PNG (#3406) and saves it
 * through the core's `OutputFiles`, with a 30-second cap so a page that hangs fails cleanly and
 * leaves nothing half-written on disk.
 */
import { app, type IpcMainInvokeEvent, type WebContents, webContents } from "electron";
import type { Core, Logger, SavedCanvasExport } from "../core";
import { TranslatableError } from "../core/errors";
import { systemRegion } from "../core/language";
import { FILES_CHANNELS } from "../shared/bridge";
import { canvasHostOf } from "../shared/canvases";
import { paperFor } from "../shared/printDocument";
import { handle } from "./ipc";

const EXPORT_TIMEOUT_MS = 30_000;
const PICTURE_SCALE = 2;
const MAX_PICTURE_PX = 16_384;
const MAX_PICTURE_CSS_PX = MAX_PICTURE_PX / PICTURE_SCALE;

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

function waitForLoad(guest: WebContents, signal: AbortSignal): Promise<void> {
  if (!guest.isLoadingMainFrame()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const clean = () => {
      guest.removeListener("did-finish-load", done);
      guest.removeListener("did-fail-load", failed);
      guest.removeListener("render-process-gone", gone);
      guest.removeListener("destroyed", gone);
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
    guest.once("did-finish-load", done);
    guest.on("did-fail-load", failed);
    guest.once("render-process-gone", gone);
    guest.once("destroyed", gone);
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

async function capturePicture(
  guest: WebContents,
): Promise<{ bytes: Uint8Array; clipped: boolean }> {
  let attachedByUs = false;
  try {
    return await withCaptureDeadline(guest, async (signal) => {
      await waitForLoad(guest, signal);
      if (signal.aborted || guest.isDestroyed()) {
        throw new TranslatableError({ key: "error.canvas.exportTimeout" });
      }
      if (!guest.debugger.isAttached()) {
        guest.debugger.attach("1.3");
        attachedByUs = true;
      }
      const metrics = (await guest.debugger.sendCommand("Page.getLayoutMetrics")) as LayoutMetrics;
      const size = metrics.cssContentSize ?? metrics.contentSize;
      const viewport = metrics.cssLayoutViewport;
      const rawWidth = Math.max(1, Math.ceil(size?.width ?? viewport?.clientWidth ?? 800));
      const rawHeight = Math.max(1, Math.ceil(size?.height ?? viewport?.clientHeight ?? 600));
      const width = Math.min(rawWidth, MAX_PICTURE_CSS_PX);
      const height = Math.min(rawHeight, MAX_PICTURE_CSS_PX);
      const clipped = rawHeight > MAX_PICTURE_CSS_PX || rawWidth > MAX_PICTURE_CSS_PX;
      const shot = (await guest.debugger.sendCommand("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale: PICTURE_SCALE },
      })) as { data: string };
      const buf = Buffer.from(shot.data, "base64");
      return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), clipped };
    });
  } finally {
    if (attachedByUs && !guest.isDestroyed() && guest.debugger.isAttached()) {
      try {
        guest.debugger.detach();
      } catch {
        // Guest detached or closed while settling.
      }
    }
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
