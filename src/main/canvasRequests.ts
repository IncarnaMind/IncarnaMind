import type { OnBeforeRequestListenerDetails } from "electron";
import type { Logger } from "../core";
import { canvasHostOf } from "../shared/canvases";

export type CanvasRequest = Pick<
  OnBeforeRequestListenerDetails,
  "resourceType" | "url" | "webContentsId"
> & { frame?: { url: string } | null };

/**
 * Which requests of the Canvases' session are a Canvas asking for its own files. `showing` says
 * whether an address belongs to a Canvas shown now.
 */
export function createCanvasRequests(
  showing: (host: string) => boolean,
  log: Pick<Logger, "info">,
) {
  const drawnIn = new Map<number, string>();
  const isOwn = ({ resourceType, url, webContentsId, frame }: CanvasRequest): boolean => {
    const host = canvasHostOf(url);
    if (host === null || !showing(host)) return false;
    if (resourceType === "mainFrame") {
      if (webContentsId !== undefined) drawnIn.set(webContentsId, host);
      return true;
    }
    // A page can ask for its first files before Chromium has its frame's address, or the frame
    // itself: the guest it is drawn in then says whose page it is.
    const address = frame?.url ?? "";
    if (address !== "" && address !== "about:blank") return canvasHostOf(address) === host;
    return webContentsId !== undefined && drawnIn.get(webContentsId) === host;
  };
  return {
    allows(request: CanvasRequest): boolean {
      const allowed = isOwn(request);
      if (!allowed) log.info("canvas.requestCancelled", { kind: request.resourceType });
      return allowed;
    },
    forget(webContentsId: number): void {
      drawnIn.delete(webContentsId);
    },
  };
}
