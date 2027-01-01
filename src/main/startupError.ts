import { accessSync, constants, statfsSync } from "node:fs";
import { DataFromNewerVersionError } from "../core/errors";
import type { Language } from "../core/language";
import { heldByAnotherProcess } from "../core/storage";
import { unsavedReason } from "../core/unsavedChanges";
import { formatShortDateTime } from "../shared/dates";
import { type MessageKey, translate } from "../shared/i18n";
import type { LibraryLoss } from "./libraryAside";

export const RELEASES_PAGE = "https://github.com/IncarnaMind/IncarnaMind/releases";

/** Index of "Download the latest version" in the buttons of a newer-data dialog. */
export const DOWNLOAD_BUTTON = 0;

/** Index of "Relaunch" in the buttons of a startup-error dialog (#3756). */
export const RELAUNCH_BUTTON = 0;

/** Index of "Save a problem report…" there: with the app closed, nothing else in it can be reached. */
export const REPORT_BUTTON = 2;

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

/** SQLite says "disk I/O error", not "full", when the files it opens the database with don't fit. */
const ROOM_TO_OPEN = 1024 * 1024;

/** Words for a start the data folder refuses, by its disk or its permissions; null for any other. */
export function folderRefused(
  error: unknown,
  language: Language,
  folder: string,
  freeBytes = freeBytesAt,
): string | null {
  const reason = unsavedReason(error);
  if (reason === "full" || (reason === "io" && freeBytes(folder) < ROOM_TO_OPEN)) {
    return translate(language, "error.startup.full");
  }
  return reason === "readOnly" || !writable(folder)
    ? translate(language, "error.startup.readOnly", { folder })
    : null;
}

export function freeBytesAt(folder: string): number {
  try {
    const { bavail, bsize } = statfsSync(folder);
    return bavail * bsize;
  } catch (error) {
    console.error("startup: the room left on the disk couldn't be read", error);
    return Number.POSITIVE_INFINITY;
  }
}

function writable(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch (error) {
    return !["EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

/** What the User can choose about a Library that can't be opened as it is. */
export type LibraryChoice =
  | "restore"
  | "showFolder"
  | "quit"
  | "report"
  | "startEmpty"
  | "openAnyway";

const CHOICES: Record<LibraryChoice, MessageKey> = {
  restore: "error.startup.library.restore",
  showFolder: "error.startup.library.show",
  quit: "error.startup.newer.quit",
  report: "feedback.report",
  startEmpty: "error.startup.library.startEmpty",
  openAnyway: "error.startup.library.openAnyway",
};

/**
 * What the User sees when the file that holds their Notes is lost or damaged, or (`asked`) after
 * they restarted to restore it: with a copy made at `copyMadeAt`, restoring comes first. `choices`
 * says what each button does.
 */
export function libraryDialog(
  loss: LibraryLoss | "asked",
  language: Language,
  folder: string,
  copyMadeAt?: string,
): StartupDialog & { choices: LibraryChoice[] } {
  const asked = loss === "asked";
  const when = copyMadeAt === undefined ? "" : formatShortDateTime(copyMadeAt, language);
  const title = translate(
    language,
    asked ? "error.startup.library.restoreTitle" : "error.startup.title",
  );
  const last = asked ? "openAnyway" : "startEmpty";
  const choices: LibraryChoice[] = when
    ? ["restore", "quit", "report", "showFolder", last]
    : ["showFolder", "quit", "report", last];
  return {
    title,
    message: title,
    detail: [
      translate(language, `error.startup.library.${asked ? "damaged" : loss}`),
      folder,
      when
        ? translate(language, "error.startup.library.copy", { when })
        : translate(language, "error.startup.library.backup"),
      ...(when ? [translate(language, "error.startup.library.restoreMoves")] : []),
      ...(asked ? [] : [translate(language, "error.startup.library.startEmptyMoves")]),
    ].join("\n\n"),
    buttons: choices.map((choice) => translate(language, CHOICES[choice], { when })),
    choices,
    defaultId: 0,
    cancelId: 1,
  };
}

/** What the User sees when start-up fails, with the data `folder` when it was being opened. */
export function startupDialog(error: unknown, language: Language, folder?: string): StartupDialog {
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
  // SQLite's own words for a held file, "database is locked", read as a broken disk; the hold ends
  // by itself, and the next start opens the same data. A hold the migration worker met arrives as
  // the cause of a `DatabaseHeldError`.
  const held =
    heldByAnotherProcess(error) || (error instanceof Error && heldByAnotherProcess(error.cause));
  return {
    title: translate(language, "error.startup.title"),
    message: translate(language, "error.startup.title"),
    detail: held
      ? translate(language, "error.startup.held")
      : (folder !== undefined && folderRefused(error, language, folder)) ||
        translate(language, "error.startup.body", { message }),
    buttons: [
      translate(language, "error.startup.relaunch"),
      translate(language, "error.startup.newer.quit"),
      translate(language, "feedback.report"),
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

export { quitAfterStartupProblem } from "./startDuringQuit";
