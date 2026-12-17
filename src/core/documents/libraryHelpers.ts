import { sep } from "node:path";
import type { LinkedFolderLayout } from "../api";
import type { Database } from "../storage";
import { pathKey } from "./batchFound";
import { type FileIdentity, parentOf } from "./files";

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
 * True when a file returned to its indexed bytes after a newer version failed to read, clearing
 * that failure. Partial-read notices (`pages-unread`, `forms-unread`) belong to the indexed version.
 */
export const isRecoveredFromFailure = (
  newVersion: boolean,
  status: string,
  failureReason: string | null,
): boolean =>
  !newVersion &&
  status !== "failed" &&
  failureReason !== null &&
  failureReason !== "pages-unread" &&
  failureReason !== "forms-unread";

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

/** Where a Document's file belongs (`documents.source_kind`). */
export type SourceKind = "linked-folder" | "data-folder" | "file";

/** Where a file belongs, and its Folder: what `placeOf` works out from its path. */
export interface Place {
  linkedFolderId: string | null;
  folderId: string | null;
  sourceKind: SourceKind;
  relativePath: string | null;
}

/** A Place's columns, set together with `placeValues`. */
export const PLACE_COLUMNS =
  "linked_folder_id = ?, folder_id = ?, source_kind = ?, relative_path = ?";

export const placeValues = (place: Place) =>
  [place.linkedFolderId, place.folderId, place.sourceKind, place.relativePath] as const;

export const placeDiffers = (
  row: {
    linked_folder_id: string | null;
    folder_id: string | null;
    source_kind: string;
    relative_path: string | null;
  },
  place: Place,
): boolean =>
  row.linked_folder_id !== place.linkedFolderId ||
  row.folder_id !== place.folderId ||
  row.source_kind !== place.sourceKind ||
  row.relative_path !== place.relativePath;

const EDITED_SIZE_SHARE = 0.1;
const EDITED_SIZE_BYTES = 16 * 1024;

/** Strings from `from` (inclusive) to `to` (exclusive): every path inside the folder `prefix`. */
export const insideRange = (prefix: string): readonly [string, string] => {
  const key = pathKey(prefix);
  const folder = key.endsWith(sep) ? key : `${key}${sep}`;
  const next = String.fromCharCode(sep.charCodeAt(0) + 1);
  return [folder, `${folder.slice(0, -1)}${next}`] as const;
};

export function windowsAlternateRanges(path: string): [string, string][] {
  const positions = [...path.matchAll(/\\/g)].map((match) => match.index);
  if (!path.endsWith("\\")) positions.push(path.length);
  return positions.map((index) => [`${path.slice(0, index)}/`, `${path.slice(0, index)}0`]);
}

export function queryWindowsAlternates<Row>(
  db: Database,
  columns: string,
  key: string,
  from: string,
  to: string,
): Row[] {
  const ranges = windowsAlternateRanges(key);
  const rows: Row[] = [];
  for (let i = 0; i < ranges.length; i += 400) {
    const batch = ranges.slice(i, i + 400);
    const select = `SELECT ${columns} FROM documents WHERE deleted_at IS NULL AND path >= ? AND path < ?
       AND (replace(path, '/', ?) = ? OR
            (replace(path, '/', ?) >= ? AND replace(path, '/', ?) < ?))`;
    rows.push(
      ...db.all<Row>(
        batch.map(() => select).join(" UNION ALL "),
        batch.flatMap(([start, end]) => [start, end, "\\", key, "\\", from, "\\", to]),
      ),
    );
  }
  return rows;
}

/**
 * Live Documents at `path` or strictly inside it (#4453): two indexed seeks joined with
 * `UNION ALL` instead of `path = ? OR (path >= ? AND path < ?)`, which SQLite runs as a full scan.
 */
export function queryDocumentsUnder<Row>(db: Database, columns: string, path: string): Row[] {
  const key = pathKey(path);
  const [from, to] = insideRange(key);
  const rows =
    from === key
      ? db.all<Row>(
          `SELECT ${columns} FROM documents
       WHERE deleted_at IS NULL AND path >= ? AND path < ?`,
          [from, to],
        )
      : db.all<Row>(
          `SELECT ${columns} FROM documents
     WHERE deleted_at IS NULL AND path = ?
     UNION ALL
     SELECT ${columns} FROM documents
     WHERE deleted_at IS NULL AND path >= ? AND path < ?`,
          [key, from, to],
        );
  if (sep === "\\") {
    rows.push(...queryWindowsAlternates<Row>(db, columns, key, from, to));
  }
  return rows;
}

/** Whether two file sizes are close enough to match a Document moved and edited across disks. */
export const closeInSize = (a: number, b: number): boolean =>
  Math.abs(a - b) <= Math.max(EDITED_SIZE_BYTES, EDITED_SIZE_SHARE * Math.max(a, b));
