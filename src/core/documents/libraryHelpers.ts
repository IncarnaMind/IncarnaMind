import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename, sep } from "node:path";
import type { DocumentKind, LinkedFolderLayout } from "../api";
import type { Database } from "../storage";
import { pathKey } from "./batchFound";
import { type FileIdentity, type FoundFile, parentOf } from "./files";
import { FILE_COLUMNS, type FileRow } from "./libraryTypes";
import { CURRENT_SINCE } from "./processing";

/** A folder is laid out flat when this share of its folders with files hold exactly one. */
const FLAT_SHARE = 0.9;
/**
 * …and there are at least this many such folders: a big, Zotero-like
 * library. A small one keeps its folders, which the User made on purpose.
 */
const FLAT_MIN_FOLDERS = 20;

/**
 * The layout a Linked folder gets: flat when nearly every folder in it that
 * holds supported files holds exactly one, as in Zotero's storage folder
 * (storage/<KEY>/paper.pdf). Takes the files' paths relative to it.
 */
export function suggestLayout(relatives: Iterable<string>): LinkedFolderLayout {
  const perFolder = new Map<string, number>();
  for (const relative of relatives) {
    const parent = parentOf(relative);
    if (parent !== "") perFolder.set(parent, (perFolder.get(parent) ?? 0) + 1);
  }
  if (perFolder.size < FLAT_MIN_FOLDERS) return "tree";
  const single = [...perFolder.values()].filter((count) => count === 1).length;
  return single / perFolder.size >= FLAT_SHARE ? "flat" : "tree";
}

/**
 * Window in which an equal `(size, mtimeMs)` can still hide a same-tick rewrite, matching Git's
 * racily-clean rule (#462): only files whose `mtimeMs` is not older than `hashedAtMs - 2 s` need
 * re-hashing on an explicit watcher notice.
 */
export const RACILY_CLEAN_MS = 2_000;

export const isRacilyClean = (mtimeMs: number, hashedAtMs: number): boolean =>
  Number.isFinite(hashedAtMs) && mtimeMs >= hashedAtMs - RACILY_CLEAN_MS;

/**
 * Whether the app stopped once while this version was being read (#5195), and it is read again by
 * itself: the reason waits with the Document until a reading ends, and only a second stop shows it.
 */
export const stoppedOnce = (status: string, failureReason: string | null): boolean =>
  failureReason === "app-stopped" && (status === "queued" || status === "extracting");

/**
 * As SQL: the app hasn't stopped twice while this Document was read. One it has waits for Retry,
 * whatever version read it last (#5198).
 */
export const NOT_STOPPED = "failure_reason IS NOT 'app-stopped'";

/**
 * True when a file returned to its indexed bytes after a newer version failed to read, clearing
 * that failure. Partial-read notices (`pages-unread`, `forms-unread`) belong to the indexed version,
 * and the app may have stopped on its very bytes: read by a newer reader (#5198), or by another job
 * (`openings`).
 */
export const isRecoveredFromFailure = (
  newVersion: boolean,
  row: Pick<FileRow, "kind" | "status" | "failure_reason" | "processing_version" | "openings">,
): boolean =>
  !newVersion &&
  row.status !== "failed" &&
  row.failure_reason !== null &&
  !stoppedOnce(row.status, row.failure_reason) &&
  !(
    row.failure_reason === "app-stopped" &&
    (row.openings >= 2 || row.processing_version < CURRENT_SINCE[row.kind as DocumentKind])
  ) &&
  row.failure_reason !== "pages-unread" &&
  row.failure_reason !== "forms-unread";

/** A file's identity on its disk (`FileIdentity`), set together with `identityValues`. */
export const IDENTITY_COLUMNS = "file_device = ?, file_number = ?, file_created_ns = ?";
export const identityValues = (identity: FileIdentity | null) =>
  [identity?.device ?? null, identity?.number ?? null, identity?.createdNs ?? null] as const;

/** Set where a Document's path comes to name a file that may be another, until it is seen. */
export const FORGET_FILE_IDENTITY =
  "file_device = NULL, file_number = NULL, file_created_ns = NULL";

/** Whether `checkKnown` actually needs to rewrite the row's metadata columns after hashing. */
export const fileMetadataChanged = (
  row: {
    size: number;
    file_mtime_ms: number | null;
    file_status: string;
    file_device: string | null;
    file_number: string | null;
    file_created_ns: string | null;
  },
  size: number,
  mtimeMs: number,
  placeChanged: boolean,
  identity: FileIdentity | null,
): boolean =>
  placeChanged ||
  row.size !== size ||
  row.file_mtime_ms !== mtimeMs ||
  row.file_status !== "available" ||
  row.file_device !== (identity?.device ?? null) ||
  row.file_number !== (identity?.number ?? null) ||
  row.file_created_ns !== (identity?.createdNs ?? null);

/**
 * Whether a file's modified time moved from the one the app knew: a Citation's card says the day
 * its Document changed from it, so the window hears of the move. A time first learnt, as for a
 * Document an older version of the app added, isn't a move, and neither is less than a millisecond:
 * no Document's time says more, and migration 0205 moves it by that to have a file looked at again.
 */
export const fileTimeMoved = (
  row: { file_mtime_ms: number | null },
  file: { mtimeMs: number },
): boolean => row.file_mtime_ms !== null && Math.abs(row.file_mtime_ms - file.mtimeMs) >= 1;

/** What one pass over the Linked folders looks at. */
export interface PassRequest {
  /** Every Linked folder, whole, and every single file. */
  all: boolean;
  /** These Linked folders, whole. */
  folders: Set<string>;
  /** These paths, and everything below them. */
  paths: Set<string>;
}

export const emptyRequest = (): PassRequest => ({
  all: false,
  folders: new Set(),
  paths: new Set(),
});

/** Where a Document's file belongs (`documents.source_kind`). */
export type SourceKind = "linked-folder" | "data-folder" | "file";

/** Where a file belongs, and its Folder: what `placeOf` works out from its path. */
export interface Place {
  linkedFolderId: string | null;
  folderId: string | null;
  sourceKind: SourceKind;
  relativePath: string | null;
  /** See `FoundFile.vaultRoot`. */
  vaultRoot: string | null;
}

/** A Place's columns, set together with `placeValues`. */
export const PLACE_COLUMNS =
  "linked_folder_id = ?, folder_id = ?, source_kind = ?, relative_path = ?, vault_root = ?";

export const placeValues = (place: Place) =>
  [
    place.linkedFolderId,
    place.folderId,
    place.sourceKind,
    place.relativePath,
    place.vaultRoot,
  ] as const;

export const placeDiffers = (
  row: {
    linked_folder_id: string | null;
    folder_id: string | null;
    source_kind: string;
    relative_path: string | null;
    vault_root: string | null;
  },
  place: Place,
): boolean =>
  row.linked_folder_id !== place.linkedFolderId ||
  row.folder_id !== place.folderId ||
  row.source_kind !== place.sourceKind ||
  row.relative_path !== place.relativePath ||
  row.vault_root !== place.vaultRoot;

const EDITED_SIZE_SHARE = 0.1;
const EDITED_SIZE_BYTES = 16 * 1024;

/** Strings from `from` (inclusive) to `to` (exclusive): every path inside the folder `prefix`. */
export const insideRange = (prefix: string): readonly [string, string] => {
  const key = pathKey(prefix);
  const folder = key.endsWith(sep) ? key : `${key}${sep}`;
  const next = String.fromCharCode(sep.charCodeAt(0) + 1);
  return [folder, `${folder.slice(0, -1)}${next}`] as const;
};

/**
 * Live Documents at `path` or strictly inside it (#4453): two indexed seeks joined with
 * `UNION ALL` instead of `path = ? OR (path >= ? AND path < ?)`, which SQLite runs as a full scan.
 */
export function queryDocumentsUnder<Row>(db: Database, columns: string, path: string): Row[] {
  const key = pathKey(path);
  const [from, to] = insideRange(key);
  if (from === key) {
    return db.all<Row>(
      `SELECT ${columns} FROM documents
       WHERE deleted_at IS NULL AND path >= ? AND path < ?`,
      [from, to],
    );
  }
  return db.all<Row>(
    `SELECT ${columns} FROM documents
     WHERE deleted_at IS NULL AND path = ?
     UNION ALL
     SELECT ${columns} FROM documents
     WHERE deleted_at IS NULL AND path >= ? AND path < ?`,
    [key, from, to],
  );
}

/**
 * What is at `path` itself, a link not followed, for why it was skipped (#4032): null when
 * nothing is there, which the reason already says.
 */
export async function entryAt(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch {
    return null;
  }
}

/** Whether two file sizes are close enough to match a Document moved and edited across disks. */
export const closeInSize = (a: number, b: number): boolean =>
  Math.abs(a - b) <= Math.max(EDITED_SIZE_BYTES, EDITED_SIZE_SHARE * Math.max(a, b));

/**
 * The ones of `named` (`goneWithName`) a file could be, its content and
 * number new. On its disk: the ones that had its creation time, which Word
 * keeps when it saves by replacing the file; else, as Pages saves, those
 * with an older modified time, whatever their size, since an editor's save
 * can make a file several times larger. From another disk: those with an
 * older modified time and a size close to its. Only the creation time
 * holds when another new file has the name.
 */
export function savedAgain(
  file: Pick<FoundFile, "path" | "size" | "mtimeMs">,
  identity: FileIdentity,
  named: readonly FileRow[],
  twins: ReadonlySet<string>,
): FileRow[] {
  const sameDisk = named.filter((row) => row.file_device === identity.device);
  const created = sameDisk.filter(
    (row) => identity.createdNs !== null && row.file_created_ns === identity.createdNs,
  );
  if (created.length > 0 || twins.has(basename(file.path))) return created;
  const older = (row: FileRow) => row.file_mtime_ms !== null && file.mtimeMs > row.file_mtime_ms;
  return named.filter(
    (row) =>
      older(row) && (row.file_device === identity.device || closeInSize(row.size, file.size)),
  );
}

/**
 * The Documents whose file went in this pass or was found missing in the
 * last, with the file's name, whose disk was known.
 */
export function goneWithName(
  db: Database,
  path: string,
  removed: readonly FileRow[],
  missingBefore: ReadonlySet<string>,
): FileRow[] {
  const recent = new Map<string, FileRow>();
  for (const row of removed) {
    if (row.file_status === "available" || missingBefore.has(row.id)) recent.set(row.id, row);
  }
  if (missingBefore.size > 0) {
    for (const row of db.all<FileRow>(
      `SELECT ${FILE_COLUMNS} FROM documents
       WHERE id IN (SELECT value FROM json_each(?)) AND file_status = 'missing'
         AND deleted_at IS NULL`,
      [JSON.stringify([...missingBefore])],
    )) {
      if (!recent.has(row.id)) recent.set(row.id, row);
    }
  }
  const name = basename(path);
  return [...recent.values()].filter(
    (row) => row.file_device !== null && basename(row.path) === name,
  );
}
