/**
 * The stubbed updater of a test build (INCARNAMIND_TEST_UPDATE, `{ version, installable }`): its
 * check finds the version the smoke test named, nothing reaches GitHub, and its install leaves
 * `update-installed` in the data folder, holding the version, before the app quits.
 */
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, autoUpdater as nativeUpdater } from "electron";
import type { Updater, UpdateSource } from "./updater";

export function testUpdateSource(spec: string, dataDir: string): UpdateSource {
  const { version, installable } = JSON.parse(spec) as { version: string; installable: boolean };
  const events = new EventEmitter();
  const autoUpdater: Updater = {
    autoDownload: false,
    checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version } }),
    downloadUpdate: async () => {
      events.emit("update-downloaded", { version });
      // On macOS a signed copy also waits for Squirrel.Mac's own download (`nativePreparation`).
      if (process.platform === "darwin")
        queueMicrotask(() => nativeUpdater.emit("update-downloaded"));
      return [];
    },
    quitAndInstall() {
      writeFileSync(join(dataDir, "update-installed"), version);
      app.quit();
    },
    on: (event, listener) => events.on(event, listener),
    once: (event, listener) => events.once(event, listener),
    removeListener: (
      event: "update-downloaded" | "error",
      listener: ((info: { version: string }) => void) | ((error: Error) => void),
    ) => events.removeListener(event, listener),
  };
  return {
    active: true,
    load: async () => ({ autoUpdater, updateCheckSendsNoInstallId: true }),
    canInstall: async () => installable,
  };
}
