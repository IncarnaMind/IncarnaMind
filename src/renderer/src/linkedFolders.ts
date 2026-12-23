/**
 * How the sidebar and the link dialog put a Linked folder into words: its
 * state on its row, the size and time a link would take, and the name of
 * the system's file manager. Pure: no store, no bridge, so the tests import it.
 */

import type { Document, LinkedFolder } from "../../core/api";
import type { Language } from "../../core/language";
import type { MessageKey, MessageParams } from "../../shared/i18n";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/**
 * What a Linked folder's row says at its end, the most pressing first:
 * - "no-access": it is there, but IncarnaMind isn't allowed to read it.
 * - "unavailable": it can't be reached (an unplugged drive).
 * - "paused": the User paused its indexing.
 * - "downloading": its online-only files are being downloaded to be indexed.
 * - "indexing": some of its files aren't processed to the end yet.
 * - "checking": it is being compared with the disk, with nothing new so far.
 * - "online-only": all indexed, but cloud placeholders were skipped.
 * - "empty": nothing in it to show.
 * - "idle": up to date; the row says nothing.
 */
export type LinkedFolderRowState =
  | { kind: "no-access" }
  | { kind: "unavailable" }
  | { kind: "paused"; indexed: number; files: number }
  | { kind: "downloading"; files: number }
  | { kind: "indexing"; indexed: number; files: number }
  | { kind: "checking" }
  | { kind: "online-only"; files: number }
  | { kind: "empty" }
  | { kind: "idle" };

/**
 * The state a Linked folder's row shows. `hasContents`: whether the sidebar
 * has anything to list inside it (sub-Folders or Documents).
 */
export function linkedFolderRowState(
  linked: Pick<LinkedFolder, "status" | "progress" | "onlineOnly" | "noAccess">,
  hasContents: boolean,
): LinkedFolderRowState {
  const { status, progress, onlineOnly } = linked;
  if (status === "unavailable")
    return linked.noAccess ? { kind: "no-access" } : { kind: "unavailable" };
  if (status === "paused") return { kind: "paused", ...progress };
  if (onlineOnly.downloading) return { kind: "downloading", files: onlineOnly.files };
  if (progress.indexed < progress.files) return { kind: "indexing", ...progress };
  if (status === "scanning") return { kind: "checking" };
  if (onlineOnly.files > 0) return { kind: "online-only", files: onlineOnly.files };
  if (!hasContents) return { kind: "empty" };
  return { kind: "idle" };
}

/**
 * The state All explains in place of "No matching items" when a Linked folder in the filter shows
 * no items yet (#822): empty (no supported files), still being read, or paused.
 */
export type LinkedFolderEmptyState = Extract<
  LinkedFolderRowState,
  { kind: "empty" | "indexing" | "checking" | "downloading" | "paused" }
>;

export function linkedFolderEmptyState(
  linked: Pick<LinkedFolder, "status" | "progress" | "onlineOnly"> | undefined,
  hasContents: boolean,
): LinkedFolderEmptyState | null {
  if (!linked) return null;
  const state = linkedFolderRowState(linked, hasContents);
  if (
    state.kind === "empty" ||
    state.kind === "indexing" ||
    state.kind === "checking" ||
    state.kind === "downloading" ||
    state.kind === "paused"
  ) {
    return state;
  }
  return null;
}

/** A whole number with the language's digit grouping: "3,214". */
export function formatCount(count: number, language: Language): string {
  return new Intl.NumberFormat(language).format(count);
}

/**
 * What the row says at its end (`short`, on one line), and in full (`full`:
 * its tooltip, and what a screen reader reads). `compact` is `short` for a
 * narrow sidebar. Null when there is nothing to say.
 */
export function rowStateLabel(
  state: LinkedFolderRowState,
  t: Translate,
  language: Language,
): { short: string; compact: string; full: string } | null {
  const n = (count: number) => formatCount(count, language);
  const same = (short: string, full: string) => ({ short, compact: short, full });
  switch (state.kind) {
    case "no-access":
      return same(t("linkedFolders.state.noAccess"), t("linkedFolders.state.noAccess.full"));
    case "unavailable":
      return same(t("linkedFolders.state.unavailable"), t("linkedFolders.state.unavailable.full"));
    case "paused":
      return same(
        t("linkedFolders.state.paused"),
        state.indexed < state.files
          ? t("linkedFolders.state.paused.progress", {
              indexed: n(state.indexed),
              files: n(state.files),
            })
          : t("linkedFolders.state.paused.full"),
      );
    case "downloading":
      return same(
        t("linkedFolders.state.downloading"),
        t(
          state.files === 1
            ? "linkedFolders.state.downloading.full.one"
            : "linkedFolders.state.downloading.full.other",
          { count: n(state.files) },
        ),
      );
    case "indexing": {
      const params = { indexed: n(state.indexed), files: n(state.files) };
      return {
        short: t("linkedFolders.state.indexing", params),
        compact: t("linkedFolders.state.indexing.compact", params),
        full: t("linkedFolders.state.indexing.full", params),
      };
    }
    case "checking":
      return same(t("linkedFolders.state.checking"), t("linkedFolders.state.checking.full"));
    case "online-only":
      return same(
        t("linkedFolders.state.onlineOnly", { count: n(state.files) }),
        t(
          state.files === 1
            ? "linkedFolders.state.onlineOnly.full.one"
            : "linkedFolders.state.onlineOnly.full.other",
          { count: n(state.files) },
        ),
      );
    case "empty":
      return {
        short: t("linkedFolders.state.empty"),
        compact: t("linkedFolders.state.empty.compact"),
        full: t("linkedFolders.state.empty.full", { formats: t("library.drop.formats") }),
      };
    case "idle":
      return null;
  }
}

/**
 * A rough duration, as the link dialog's estimate puts it: "under a minute",
 * "about 4 minutes", "about 2 hours". Hours round to the nearest one; an
 * estimate is never precise, so it doesn't pretend to be.
 */
export function formatDuration(seconds: number, t: Translate): string {
  if (seconds < 60) return t("duration.underMinute");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return minutes === 1
      ? t("duration.minutes.one")
      : t("duration.minutes.other", { count: minutes });
  }
  const hours = Math.round(seconds / 3600);
  return hours === 1 ? t("duration.hours.one") : t("duration.hours.other", { count: hours });
}

/** A folder's name: the last part of its path. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  return parts.at(-1) ?? path;
}

/**
 * The message key for unreadable subfolders inside a Linked folder: says "not allowed to read"
 * only when every failure is a permission refusal (EACCES/EPERM); otherwise uses can't-read words.
 */
export function unreadableFoldersMessageKey(
  folders: NonNullable<LinkedFolder["unreadableFolders"]>,
): MessageKey {
  const noAccess =
    folders.codes.length > 0 &&
    folders.codes.every((code) => code === "EACCES" || code === "EPERM");
  if (noAccess) {
    return folders.count === 1
      ? "linkedFolders.unreadableFolders.one"
      : "linkedFolders.unreadableFolders.other";
  }
  return folders.count === 1
    ? "linkedFolders.unreadableFolders.cantRead.one"
    : "linkedFolders.unreadableFolders.cantRead.other";
}

/**
 * What a Document's row says at its end about its file, and why its file
 * can't be opened or shown: nothing for a file that is where it was.
 */
export function fileStatusLabel({
  fileStatus,
  fileBlocked,
}: Pick<Document, "fileStatus" | "fileBlocked">): {
  short: MessageKey;
  full: MessageKey;
  reason: MessageKey;
} | null {
  switch (fileStatus) {
    case "missing":
      return {
        short: "documents.fileShort.missing",
        full: "documents.file.missing",
        reason: "documents.file.missingReason",
      };
    case "unavailable":
      if (fileBlocked === "held") {
        return {
          short: "documents.fileShort.held",
          full: "documents.file.held",
          reason: "documents.file.heldReason",
        };
      }
      if (fileBlocked === "refused") {
        return {
          short: "documents.fileShort.unavailable",
          full: "documents.file.refused",
          reason: "documents.file.refusedReason",
        };
      }
      return {
        short: "documents.fileShort.unavailable",
        full: "documents.file.unavailable",
        reason: "documents.file.unavailableReason",
      };
    case "available":
      return null;
  }
}
