import { app, BrowserWindow, dialog } from "electron";
import type { Core } from "../core";
import type { Language } from "../core/language";
import { translate } from "../shared/i18n";
import type { AppEnd } from "./appEnd";
import { failUpdate, prepareUpdate, type UpdateHandoff, updateAccess } from "./instanceUpdate";
import type { FileLogger } from "./log";
import { systemBrowser } from "./platform";
import type { createQuitWait } from "./quitWait";
import type { Instance } from "./singleInstance";
import { exitAfterFailedUpdate, restartAfterFailedUpdate } from "./startDuringQuit";
import { DOWNLOAD_BUTTON, RELEASES_PAGE, updateStartupDialog } from "./startupError";
import { showMessageBox } from "./systemDialogs";
import { type serveUpdateOffers, testUpdateSetup } from "./updateOffer";
import { startAutoUpdates } from "./updater";
import type { createWindowStore } from "./windowState";

export async function showUpdateProblem(
  logger: FileLogger,
  language: Language,
  currentVersion?: string,
  targetVersion?: string,
): Promise<void> {
  const options = updateStartupDialog(language, currentVersion, targetVersion);
  const { response } = await dialog.showMessageBox({ type: "error", ...options });
  if (response === DOWNLOAD_BUTTON) {
    await systemBrowser.open(RELEASES_PAGE).catch((error: unknown) => {
      logger.exception("app.updateDownloadFailed", error);
    });
  }
}

export interface CoreUpdateParams {
  core: Core;
  logger: FileLogger;
  appEnd: AppEnd | null;
  instance: Instance;
  windowStore: ReturnType<typeof createWindowStore>;
  quitWait: ReturnType<typeof createQuitWait>;
  appWindows(): BrowserWindow[];
  settleQuit(): Promise<boolean>;
  setClosingForUpdate(): void;
  offers: ReturnType<typeof serveUpdateOffers>;
  testHooks: boolean;
}

export async function runReadyUpdates(params: CoreUpdateParams): Promise<void> {
  const { core, logger, appEnd, instance, windowStore, quitWait, offers } = params;
  if (params.testHooks && !process.env.INCARNAMIND_TEST_UPDATE) return;
  if (instance.kind === "owner" && instance.owner.pendingUpdate) {
    const { language } = await core.getSettings();
    await showMessageBox(BrowserWindow.getFocusedWindow() ?? params.appWindows()[0] ?? null, {
      type: "info",
      message: translate(language, "update.pending.detail"),
      buttons: [translate(language, "update.pending.dismiss")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
  }
  let handoff: UpdateHandoff | undefined;
  const updates = startAutoUpdates(
    core,
    async () => {
      if (!(await params.settleQuit())) return false;
      await quitWait.beforeOwnExit();
      return true;
    },
    (error, language, reopens) => {
      params.setClosingForUpdate();
      windowStore.markQuitting();
      logger.exception("app.updateInstallFailed", error);
      let recoveryId: string | undefined;
      try {
        if (handoff) {
          if (!failUpdate(app.getPath("userData"), handoff.id))
            throw new Error("The failed install no longer owns its update handoff.");
          recoveryId = handoff.id;
        } else if (updateAccess(app.getPath("userData"), app.getVersion()).kind !== "empty") {
          throw new Error("The failed install could not confirm its update handoff.");
        }
      } catch (recoveryError) {
        logger.exception("app.updateRecoveryFailed", recoveryError);
        for (const window of BrowserWindow.getAllWindows()) window.hide();
        if (!reopens) return;
        void showUpdateProblem(logger, language, app.getVersion(), handoff?.targetVersion)
          .catch((problemError: unknown) =>
            logger.exception("app.updateProblemFailed", problemError),
          )
          .finally(() => quitWait.beforeOwnExit())
          .finally(() => exitAfterFailedUpdate(app, () => quitWait.closeBeforeOwnExit(), null));
        return;
      }
      if (!reopens) return;
      void quitWait
        .beforeOwnExit()
        .finally(() =>
          restartAfterFailedUpdate(
            app,
            async () => {
              for (const window of BrowserWindow.getAllWindows()) window.hide();
              const response = dialog.showMessageBoxSync({
                type: "error",
                title: translate(language, "update.failed.title"),
                message: translate(language, "update.failed.title"),
                detail: translate(language, "update.failed.detail"),
                buttons: [
                  translate(language, "update.failed.reopen"),
                  translate(language, "update.failed.download"),
                ],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
              });
              if (response === 1) {
                const target = handoff?.targetVersion;
                const url = target ? `${RELEASES_PAGE}/tag/v${target}` : RELEASES_PAGE;
                await systemBrowser.open(url).catch((openError: unknown) => {
                  logger.exception("app.updateDownloadFailed", openError);
                });
              }
            },
            () => quitWait.closeBeforeOwnExit(),
            recoveryId,
          ),
        )
        .catch((exitError: unknown) => logger.exception("app.updateExitFailed", exitError));
    },
    (reopens) => {
      params.setClosingForUpdate();
      windowStore.markQuitting();
      appEnd?.asking("update");
      if (instance.kind === "owner") instance.owner.installing(reopens);
    },
    (version, reopens) => {
      if (instance.kind !== "owner") throw new Error("Only the data owner can install an update.");
      handoff = prepareUpdate(
        app.getPath("userData"),
        instance.owner.identity,
        app.getVersion(),
        version,
        reopens,
      );
      params.setClosingForUpdate();
      windowStore.markQuitting();
      instance.owner.quitting();
      for (const window of BrowserWindow.getAllWindows()) window.hide();
    },
    offers.set,
    await testUpdateSetup(app.getPath("userData")),
  );
  offers.follow(updates);
}
