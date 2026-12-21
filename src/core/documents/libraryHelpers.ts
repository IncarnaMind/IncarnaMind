import type { Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { sep } from "node:path";
import type { LinkedFolderLayout } from "../api";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
import { pathKey } from "./batchFound";
import { type FileIdentity, parentOf, pathIn, statFile } from "./files";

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
    vault_root?: string | null;
  },
  size: number,
  mtimeMs: number,
  placeChanged: boolean,
  identity: FileIdentity | null,
  vaultChanged = false,
): boolean =>
  placeChanged ||
  vaultChanged ||
  row.size !== size ||
  row.file_mtime_ms !== mtimeMs ||
  row.file_status !== "available" ||
  row.file_device !== (identity?.device ?? null) ||
  row.file_number !== (identity?.number ?? null) ||
  row.file_created_ns !== (identity?.createdNs ?? null);

export function updateKnownDocumentRow(
  db: Database,
  placeColumns: string,
  args: {
    id: string;
    size: number;
    mtimeMs: number;
    place: readonly (string | null)[];
    identity: FileIdentity | null;
    vaultRoot: string | null;
    at: string;
  },
): void {
  db.run(
    `UPDATE documents SET size = ?, file_mtime_ms = ?, file_status = 'available',
       ${placeColumns}, ${IDENTITY_COLUMNS}, vault_root = ?, updated_at = ?
     WHERE id = ?`,
    [
      args.size,
      args.mtimeMs,
      ...args.place,
      ...identityValues(args.identity),
      args.vaultRoot,
      args.at,
      args.id,
    ],
  );
}

export function updateRelocatedDocumentRow(
  db: Database,
  placeColumns: string,
  args: {
    id: string;
    path: string;
    name: string;
    size: number;
    mtimeMs: number;
    place: readonly (string | null)[];
    identity: FileIdentity | null;
    vaultRoot: string | null;
    at: string;
  },
): void {
  db.run(
    `UPDATE documents SET path = ?, ${placeColumns}, file_status = 'available',
       size = ?, file_mtime_ms = ?, name = ?, ${IDENTITY_COLUMNS}, vault_root = ?, updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [
      args.path,
      ...args.place,
      args.size,
      args.mtimeMs,
      args.name,
      ...identityValues(args.identity),
      args.vaultRoot,
      args.at,
      args.id,
    ],
  );
}

/**
 * Whether a file's modified time moved from the one the app knew: a Citation's card says the day
 * its Document changed from it, so the window hears of the move. A time first learnt, as for a
 * Document an older version of the app added, isn't a move.
 */
export const fileTimeMoved = (
  row: { file_mtime_ms: number | null },
  file: { mtimeMs: number },
): boolean => row.file_mtime_ms !== null && row.file_mtime_ms !== file.mtimeMs;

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

/** Whether a file can be opened for reading, without reading any of it. */
export async function canOpen(path: string): Promise<boolean> {
  try {
    const handle = await open(path, "r");
    await handle.close();
    return true;
  } catch {
    return false;
  }
}

/** Reports every Linked folder touched by a completed pass so vault link caches invalidate (#576). */
export function notifyTouchedLinkedFolders<T extends { id: string }>(
  taken: PassRequest,
  linked: T[],
  ownerOf: (path: string, rows: T[]) => T | undefined,
  notify?: (linkedFolderId: string) => void,
): void {
  if (!notify) return;
  const seen = new Set<string>(taken.all ? linked.map((row) => row.id) : taken.folders);
  if (!taken.all) {
    for (const path of taken.paths) {
      const owner = ownerOf(path, linked);
      if (owner) seen.add(owner.id);
    }
  }
  for (const id of seen) notify(id);
}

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

const LOCATE_SAMPLE = 100;

/**
 * Whether `folder` holds one of a Linked folder's files at its relative path,
 * those whose file was last seen first.
 */
export async function holdsAny(
  folder: string,
  documents: readonly { relative_path: string; file_status: string }[],
): Promise<boolean> {
  const sample = [...documents]
    .sort((a, b) => Number(a.file_status === "missing") - Number(b.file_status === "missing"))
    .slice(0, LOCATE_SAMPLE);
  for (const each of sample) {
    if (await statFile(pathIn(folder, each.relative_path)).catch(() => undefined)) return true;
  }
  return false;
}

/** A Linked folder's id, as the API takes it. */
export function parseLinkedFolderId(idInput: unknown): string {
  if (typeof idInput !== "string" || idInput === "") {
    throw new InvalidInputError("A Linked folder id is required.");
  }
  return idInput;
}
