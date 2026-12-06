/**
 * What the window asks of a Canvas it shows, for its check (#4170): the text its page shows, or to
 * bring a sentence into view a moment. Asked of the guest that window draws, at that showing's
 * address, through `CANVAS_IN_CHANNEL`, which its preload alone hears. Its text comes back on the
 * channel out, checked as every message from it is (./canvases).
 */
import { type IpcMainInvokeEvent, ipcMain, webContents } from "electron";
import type { Core, Logger } from "../core";
import { FILES_CHANNELS } from "../shared/bridge";
import { CANVAS_IN_CHANNEL, canvasHostOf, readCanvasAsk } from "../shared/canvases";

export function serveCanvasAsks(
  core: Core,
  options: { log: Logger; trusted(event: IpcMainInvokeEvent): boolean },
): void {
  ipcMain.handle(FILES_CHANNELS.askCanvas, (event, host: unknown, value: unknown): boolean => {
    if (!options.trusted(event)) throw new Error("Refused a call from an unknown page.");
    const ask = readCanvasAsk(value);
    if (typeof host !== "string" || !ask || core.canvasShowing(host) === null) return false;
    const guest = webContents
      .getAllWebContents()
      .find(
        (each) =>
          each.getType() === "webview" &&
          !each.isDestroyed() &&
          each.hostWebContents === event.sender &&
          canvasHostOf(each.getURL()) === host,
      );
    if (!guest) {
      options.log.info("canvas.askUnanswered", { kind: ask.kind });
      return false;
    }
    guest.send(CANVAS_IN_CHANNEL, ask);
    return true;
  });
}
