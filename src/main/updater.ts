/**
 * Auto-update from GitHub Releases, with electron-updater.
 *
 * A packaged app checks the latest published release at startup and then every six hours
 * (`./updateSchedule`), and shows what it finds on the card at the foot of the sidebar
 * (`./updateOffer`), never in a dialog. Development and the tests run the app unpackaged, so they
 * never check.
 *
 * - Where an update can install itself (Windows, the Linux AppImage, a macOS build signed
 *   with a Developer ID), it downloads in the background and installs when the User quits.
 *   Once it's downloaded, the card's Restart installs it straight away.
 * - An unsigned macOS build can't install updates: Squirrel.Mac refuses to update an app
 *   that isn't signed with a Developer ID. The Linux .deb doesn't either: electron-updater
 *   installs it as root through `pkexec bash -c 'dpkg -i …'` (#1178). In both, the User is
 *   told that a new version is out, and the card's Download opens its page instead.
 *
 * The check sends nothing of the User's, so it needs no consent; the Privacy page lists
 * it, and the User can turn automatic checks off there. They are on by default.
 */
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { app, autoUpdater as nativeUpdater } from "electron";
import type { Core, ExternalService, Language, PrivacySettings, Settings } from "../core";
import type { UpdateOffer } from "../shared/bridge";
import { canInstallUpdates } from "./updateInstallable";
import { restartToInstall } from "./updateRestart";
import { type ScheduleClock, scheduleUpdateChecks } from "./updateSchedule";

/** Where update checks go. */
const GITHUB_RELEASES: Readonly<ExternalService> = {
  id: "https://github.com",
  name: "GitHub Releases",
};

interface SettingsSource {
  getSettings(): Promise<Pick<Settings, "language">>;
  getPrivacySettings(): Promise<Pick<PrivacySettings, "automaticUpdateChecks">>;
}

let installing = false;
let quittingToInstall = false;
let reopening = false;
let downloadedUpdate = false;

/** Whether quitting installs a downloaded update: the updater acts at the app's own `quit`. */
export function updateInstallsAtQuit(): boolean {
  return downloadedUpdate || installing || quittingToInstall;
}

export function canReopenAfterUpdate(): boolean {
  if (installing || quittingToInstall) return false;
  reopening = true;
  return true;
}

/** Lists the update check on the Privacy page, on or off as the User chose. */
export function registerUpdateCheck(core: Pick<Core, "networkTraffic" | "getPrivacySettings">) {
  core.networkTraffic.register({
    id: "update-check",
    service: GITHUB_RELEASES,
    enabled: async () => (await core.getPrivacySettings()).automaticUpdateChecks,
  });
}

/** electron-updater kept its install ID here before #2557; nothing reads it now. */
function removeOldInstallId(): void {
  try {
    unlinkSync(join(app.getPath("userData"), ".updaterId"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("The old update install ID could not be removed:", error);
    }
  }
}

/** What the checks use of electron-updater's `autoUpdater`. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit?: boolean;
  disableDifferentialDownload?: boolean;
  readonly installerPath?: string | null;
  readonly netSession?: Pick<Electron.Session, "webRequest">;
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string };
  } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(): void;
  on(event: "update-downloaded", listener: (info: { version: string }) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  removeListener(
    event: "update-downloaded",
    listener: (info: { version: string }) => void,
  ): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
}

export interface UpdateSource {
  /** Only a packaged app checks, or a test build given a stand-in. */
  active: boolean;
  load(): Promise<{ autoUpdater: Updater; updateCheckSendsNoInstallId: boolean }>;
  canInstall(): Promise<boolean>;
}

const packagedSource = (): UpdateSource => ({
  active: app.isPackaged,
  load: () => import("./autoUpdater"),
  canInstall: canInstallUpdates,
});

/**
 * Starts this run's update checks in the background, at once and then on `scheduleUpdateChecks`'s
 * turns, and offers what they find on the sidebar's card (`offer`). Null in an unpackaged app. The
 * checks do nothing while the User has automatic update checks off.
 */
export function startAutoUpdates(
  core: SettingsSource,
  settleQuit: () => Promise<boolean>,
  installFailed: (error: unknown, language: Language, reopens: boolean) => void,
  installStarted: (reopens: boolean) => void,
  prepareInstall: (targetVersion: string, reopens: boolean) => void,
  offer: (offer: UpdateOffer | null) => void,
  setup: { source?: UpdateSource; clock?: ScheduleClock } = {},
): { due(): void; restart(version: string): Promise<void> } | null {
  const source = setup.source ?? packagedSource();
  if (!source.active) return null;
  removeOldInstallId();
  let preparedReopens: boolean | undefined;
  const prepare = (version: string, reopens: boolean): boolean => {
    if (preparedReopens !== undefined) return false;
    prepareInstall(version, reopens);
    quittingToInstall = true;
    preparedReopens = reopens;
    return true;
  };
  const beginInstall = (reopens: boolean) => {
    if (installing) return;
    installing = true;
    installStarted(reopens);
  };
  nativeUpdater.on("before-quit-for-update", () => {
    if (preparedReopens !== undefined) beginInstall(preparedReopens);
  });
  let failureHandled = false;
  const failed = (error: unknown, language: Language, reopens: boolean) => {
    if (failureHandled) return;
    failureHandled = true;
    beginInstall(reopens);
    installFailed(error, language, reopens);
  };
  /** The download done and offered: it installs on Restart, or when the User quits. */
  let downloaded: { version: string; language: Language } | undefined;
  let restarting = false;
  let loading: Promise<{ autoUpdater: Updater; installable: boolean } | null> | null = null;
  const load = () => {
    loading ??= (async () => {
      const { autoUpdater, updateCheckSendsNoInstallId } = await source.load();
      if (!updateCheckSendsNoInstallId) return null;
      autoUpdater.disableDifferentialDownload = true;
      app.on("quit", () => {
        const update = downloaded;
        if (!update) {
          autoUpdater.autoInstallOnAppQuit = false;
          return;
        }
        const reopens = reopening;
        try {
          if (prepare(update.version, reopens)) {
            beginInstall(reopens);
            autoUpdater.once("error", (error: unknown) => failed(error, update.language, reopens));
          }
        } catch (error) {
          failed(error, update.language, reopens);
        }
      });
      const installable = await source.canInstall();
      autoUpdater.autoDownload = false;
      return { autoUpdater, installable };
    })().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return loading;
  };

  const automatic = async () => (await core.getPrivacySettings()).automaticUpdateChecks;
  const check = async () => {
    if (restarting || installing || quittingToInstall) return;
    const { language } = await core.getSettings();
    const updater = await load();
    // Switched off, or a restart begun, while the settings and the updater loaded.
    if (!updater || restarting || !(await automatic())) return;
    const { autoUpdater, installable } = updater;
    const preparing = process.platform === "darwin" && installable ? nativePreparation() : null;
    let fetched: { version: string; language: Language } | undefined;
    const onDownloaded = (info: { version: string }) => {
      fetched = { version: info.version, language };
    };
    if (installable) autoUpdater.on("update-downloaded", onDownloaded);
    try {
      // Null when the updater is inactive, e.g. on Linux outside an AppImage and a .deb.
      const result = await autoUpdater.checkForUpdates();
      // Nothing downloads once the User switched checks off or pressed Restart meanwhile: Restart
      // installs the version its card named.
      if (!result?.isUpdateAvailable || restarting || !(await automatic())) return;
      const { version } = result.updateInfo;
      if (!installable) {
        offer({ kind: "download", version });
        return;
      }
      if (downloaded?.version === version) return;
      // A newer version replaces the one waiting; if its download fails while the older file is
      // still intact on disk, restore the older offer, else leave nothing marked as downloaded.
      const previous = downloaded;
      const previousPath = previous ? (autoUpdater.installerPath ?? null) : null;
      if (previous) {
        downloaded = undefined;
        downloadedUpdate = false;
        offer(null);
      }
      try {
        await Promise.all([
          autoUpdater.downloadUpdate(),
          preparing?.result.then((failure) => {
            if (failure) {
              throw failure.error;
            }
          }),
        ]);
      } catch (error) {
        const canRestore =
          previous &&
          (process.platform === "darwin"
            ? !fetched
            : Boolean(
                previousPath &&
                  autoUpdater.installerPath === previousPath &&
                  existsSync(previousPath),
              ));
        if (canRestore) {
          downloaded = previous;
          downloadedUpdate = true;
          offer({ kind: "ready", version: previous.version });
        }
        throw error;
      }
      if (!fetched) throw new Error("The update download completed without its target version.");
      downloaded = fetched;
      downloadedUpdate = true;
      offer({ kind: "ready", version: fetched.version });
    } finally {
      autoUpdater.removeListener("update-downloaded", onDownloaded);
      preparing?.close();
    }
  };

  /** No check starts while it runs; Keep open or a failed install lets the next press work. */
  const restart = async (version: string) => {
    const update = downloaded;
    // `downloaded` is cleared while a download runs, so Restart never meets one.
    if (!update || update.version !== version || restarting) return;
    restarting = true;
    let quitting = false;
    try {
      const updater = await loading;
      if (!updater) return;
      const { autoUpdater } = updater;
      quitting = await restartToInstall(
        {
          quitAndInstall() {
            const onError = (error: unknown) => {
              restarting = false;
              failed(error, update.language, true);
            };
            try {
              prepare(update.version, true);
              if (process.platform !== "darwin") beginInstall(true);
              autoUpdater.once("error", onError);
              autoUpdater.quitAndInstall();
            } catch (error) {
              autoUpdater.removeListener("error", onError);
              onError(error);
            }
          },
        },
        settleQuit,
        app,
      );
    } finally {
      if (!quitting) restarting = false;
    }
  };

  const checks = scheduleUpdateChecks({
    check,
    enabled: automatic,
    // Offline, rate-limited, or no release yet: the next turn tries again.
    failed: (error) => console.warn("The update check failed:", error),
    ...(setup.clock && { clock: setup.clock }),
  });
  checks.start();
  return { due: checks.due, restart };
}

function nativePreparation() {
  const prepared = Promise.withResolvers<{ error: unknown } | null>();
  const close = () => {
    nativeUpdater.removeListener("update-downloaded", downloaded);
    nativeUpdater.removeListener("error", failed);
  };
  const downloaded = () => {
    close();
    prepared.resolve(null);
  };
  const failed = (error: unknown) => {
    close();
    prepared.resolve({ error });
  };
  nativeUpdater.once("update-downloaded", downloaded);
  nativeUpdater.once("error", failed);
  return { result: prepared.promise, close };
}
