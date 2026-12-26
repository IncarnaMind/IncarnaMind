/**
 * The questions a start asks in a dialog, before there is a core: what to do when the data folder
 * can't be opened, and the restore a restart was asked for.
 */
import { app, dialog, shell } from "electron";
import { DataFromNewerVersionError } from "../core/errors";
import { type Language, resolveLanguage } from "../core/language";
import type { LibraryCopy } from "../core/libraryCopies";
import { translate } from "../shared/i18n";
import { systemReason } from "../shared/systemReasons";
import {
  cancelLibraryRestore,
  type LibraryLoss,
  libraryLoss,
  moveLibraryAside,
  RestorePendingError,
  restoreLibraryCopy,
} from "./libraryAside";
import { createLibraryCopiesAdapter } from "./libraryCopyStore";
import type { FileLogger } from "./log";
import { systemBrowser } from "./platform";
import { saveProblemReport } from "./saveProblemReport";
import { relaunchOptions } from "./startDuringQuit";
import {
  DOWNLOAD_BUTTON,
  type LibraryChoice,
  libraryDialog,
  RELAUNCH_BUTTON,
  RELEASES_PAGE,
  REPORT_BUTTON,
  startupDialog,
} from "./startupError";

export async function showStartupError(logger: FileLogger, error: unknown): Promise<void> {
  logger.exception("app.startFailed", error);
  let failure = error;
  const loss = failure instanceof RestorePendingError ? null : libraryLoss(failure);
  if (loss) {
    try {
      await askAboutLibrary(logger, loss);
      return;
    } catch (pending) {
      if (!(pending instanceof RestorePendingError)) throw pending;
      logger.exception("app.restorePending", pending);
      failure = pending;
    }
  }
  const language = systemLanguage();
  const options = startupDialog(failure, language, app.getPath("userData"));
  const ask = () => dialog.showMessageBox({ type: "error", ...options });
  let { response } = await ask();
  while (response === REPORT_BUTTON) {
    await saveReport(logger, language);
    ({ response } = await ask());
  }
  if (failure instanceof DataFromNewerVersionError) {
    if (response === DOWNLOAD_BUTTON) {
      await systemBrowser.open(RELEASES_PAGE).catch((openError: unknown) => {
        logger.exception("app.startFailed", openError);
      });
    }
    return;
  }
  if (response === RELAUNCH_BUTTON) relaunch();
}

/**
 * Asks what to do about a Library that can't be opened as it is, or (`asked`) one the User
 * restarted to restore, and does it. True when it is to be opened as it is.
 */
export async function askAboutLibrary(
  logger: FileLogger,
  loss: LibraryLoss | "asked",
): Promise<boolean> {
  const language = systemLanguage();
  const dataDir = app.getPath("userData");
  const { store } = createLibraryCopiesAdapter(dataDir, logger);
  const newestGood = () =>
    store.newestGood().catch((error: unknown) => {
      logger.exception("libraryCopy.notRead", error);
      return null;
    });
  let copy = await newestGood();
  if (loss === "asked" && !copy) return true;
  for (;;) {
    const { choices, ...options } = libraryDialog(loss, language, dataDir, copy?.madeAt);
    const { response } = await dialog.showMessageBox({ type: "error", ...options });
    const choice: LibraryChoice = choices[response] ?? "quit";
    if (choice === "openAnyway") {
      cancelLibraryRestore(dataDir);
      return true;
    }
    if (choice === "report") {
      await saveReport(logger, language);
      continue;
    }
    if (choice === "restore" && copy) {
      if (restore(logger, dataDir, copy, language)) return false;
      copy = await newestGood();
      continue;
    }
    if (choice === "startEmpty") {
      if (startEmpty(logger, dataDir, language)) return false;
      continue;
    }
    if (choice === "showFolder") {
      const failure = await shell.openPath(dataDir);
      if (failure) logger.error("app.dataFolderNotShown", { error: failure });
    }
    return false;
  }
}

const systemLanguage = () => resolveLanguage("system", app.getPreferredSystemLanguages());

function relaunch(): void {
  app.releaseSingleInstanceLock();
  app.relaunch(relaunchOptions());
}

/** Whether the copy took the database's place, and IncarnaMind opens again with it. */
function restore(
  logger: FileLogger,
  dataDir: string,
  copy: LibraryCopy,
  language: Language,
): boolean {
  try {
    restoreLibraryCopy(dataDir, copy);
  } catch (error) {
    if (error instanceof RestorePendingError) throw error;
    logger.exception("app.restoreFailed", error);
    showFailure(translate(language, "error.startup.library.notRestored"), error, language);
    return false;
  }
  logger.info("app.restored", { madeAt: copy.madeAt, beforeUpdate: copy.beforeUpdate });
  relaunch();
  return true;
}

/** Whether the Library's files were moved aside, and IncarnaMind opens again without them. */
function startEmpty(logger: FileLogger, dataDir: string, language: Language): boolean {
  try {
    moveLibraryAside(dataDir);
  } catch (error) {
    if (error instanceof RestorePendingError) throw error;
    logger.exception("app.startEmptyFailed", error);
    showFailure(translate(language, "error.startup.library.notMoved"), error, language);
    return false;
  }
  logger.info("app.startEmpty");
  relaunch();
  return true;
}

async function saveReport(logger: FileLogger, language: Language): Promise<void> {
  await saveProblemReport(null, app.getPath("userData"), language).catch((error: unknown) => {
    logger.exception("problemReport.failed", error);
    showFailure(translate(language, "problemReport.failed"), error, language);
  });
}

function showFailure(title: string, error: unknown, language: Language): void {
  const words = error instanceof Error ? error.message : String(error);
  const reason = systemReason(words);
  dialog.showErrorBox(title, reason ? translate(language, reason) : words);
}
