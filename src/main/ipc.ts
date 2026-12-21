import { type IpcMainInvokeEvent, ipcMain } from "electron";
import type { Core } from "../core";
import { coreApiMethods } from "../core/api";
import { channelFor } from "../shared/bridge";
import { errorForWindow } from "../shared/errorWording";

/**
 * `ipcMain.handle`, sending a failure's wording to the window with its sentence, so the window can
 * say it in the interface language (#627).
 */
export function handle(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await listener(event, ...args);
    } catch (error) {
      throw errorForWindow(error);
    }
  });
}

export function serveCoreMethods(
  core: Core,
  trusted: (event: IpcMainInvokeEvent) => boolean,
): void {
  for (const method of coreApiMethods) {
    handle(channelFor(method), (event, ...args) => {
      if (!trusted(event)) throw new Error("Refused a call from an unknown page.");
      core.windowCalled(event.sender.id, method, args[0]);
      return Reflect.apply(core[method], core, args) as Promise<unknown>;
    });
  }
}
