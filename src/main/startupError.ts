import { DataFromNewerVersionError } from "../core/errors";
import type { Language } from "../core/language";
import { heldByAnotherProcess } from "../core/storage";
import { translate } from "../shared/i18n";

export const RELEASES_PAGE = "https://github.com/IncarnaMind/IncarnaMind/releases";

/** Index of "Download the latest version" in the buttons of a newer-data dialog. */
export const DOWNLOAD_BUTTON = 0;

/** Index of "Relaunch" in the buttons of a startup-error dialog (#3756). */
export const RELAUNCH_BUTTON = 0;

export interface StartupDialog {
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

export function updateStartupDialog(
  language: Language,
  currentVersion?: string,
  targetVersion?: string,
): StartupDialog {
  const title = translate(language, "error.startup.update.title");
  const detail = currentVersion
    ? targetVersion
      ? translate(language, "error.startup.update.body", {
          old: currentVersion,
          new: targetVersion,
        })
      : translate(language, "error.startup.update.withCurrent", { old: currentVersion })
    : targetVersion
      ? translate(language, "error.startup.update.withTarget", { new: targetVersion })
      : translate(language, "error.startup.update.unknown");
  return {
    title,
    message: title,
    detail,
    buttons: [
      translate(language, "error.startup.newer.download"),
      translate(language, "error.startup.newer.quit"),
    ],
    defaultId: DOWNLOAD_BUTTON,
    cancelId: 1,
  };
}

/** What the User sees when start-up fails. */
export function startupDialog(error: unknown, language: Language): StartupDialog {
  if (error instanceof DataFromNewerVersionError) {
    return {
      title: translate(language, "error.startup.newer.title"),
      message: translate(language, "error.startup.newer.title"),
      detail: translate(language, "error.startup.newer.body"),
      buttons: [
        translate(language, "error.startup.newer.download"),
        translate(language, "error.startup.newer.quit"),
      ],
      defaultId: DOWNLOAD_BUTTON,
      cancelId: 1,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  // SQLite's own words for a held file, "disk I/O error" or "database is locked", read as a broken
  // disk; the hold ends by itself, and the next start opens the same data (#2067). A hold the
  // migration worker met arrives as the cause of a `DatabaseHeldError`.
  const held =
    heldByAnotherProcess(error) || (error instanceof Error && heldByAnotherProcess(error.cause));
  return {
    title: translate(language, "error.startup.title"),
    message: translate(language, "error.startup.title"),
    detail: held
      ? translate(language, "error.startup.held")
      : translate(language, "error.startup.body", { message }),
    buttons: [
      translate(language, "error.startup.relaunch"),
      translate(language, "error.startup.newer.quit"),
    ],
    defaultId: RELAUNCH_BUTTON,
    cancelId: 1,
  };
}

/**
 * What the User sees when nothing starts: another copy may still be starting on their data folder
 * (`busy`, #1352), or this copy couldn't open its window, twice, while another was quitting
 * (`stalled`, #1448).
 */
export function startupProblem(
  language: Language,
  reason: "busy" | "starting" | "quitting" | "installing" | "stalled",
): { title: string; detail: string } {
  return {
    title: translate(language, "error.startup.title"),
    detail: translate(language, `error.startup.${reason}`),
  };
}

/**
 * Shows a startup problem once Electron is ready, then quits through `app.quit()`. On Windows and
 * Linux `whenReady` resolves inside `PreMainMessageLoopRun`, before Electron's message-loop exit
 * path is armed; calling `app.exit(0)` there falls back to raw `exit(0)`, skipping Chromium's
 * child-process teardown and leaving `NetworkService` alive on the data folder (#1741).
 */
export function quitAfterStartupProblem(
  app: { whenReady(): Promise<void>; quit(): void },
  show: () => Promise<void> | void,
  onError: (error: unknown) => void,
): void {
  void app.whenReady().then(async () => {
    try {
      await show();
    } catch (error) {
      onError(error);
    } finally {
      app.quit();
    }
  });
}
