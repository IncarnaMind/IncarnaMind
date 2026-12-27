/**
 * Case-only and Unicode-form path alias detection for Linked folders on case-insensitive disks
 * (macOS APFS/HFS+, Windows NTFS). Runs only for newly appeared or single-path events, never on
 * unchanged files during a full folder walk.
 */
import { realpath } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { Database } from "../storage";
import { type FileIdentity, type HashedFile, isGone, statFile } from "./files";
import { FILE_COLUMNS, type FileRow } from "./libraryTypes";

const MAY_FOLD_CASE = process.platform === "darwin" || process.platform === "win32";
const realpathNative = promisify(realpath.native);

/** Canonical case- and NFC-folded POSIX path key for comparing two paths in one folder. */
export const foldPath = (path: string): string =>
  path.split(sep).join("/").normalize("NFC").toLowerCase();

/** True when `a` and `b` spell the same path after Unicode NFC and case folding, but differ literally. */
export const isCaseOrFormAlias = (a: string, b: string): boolean =>
  a !== b && foldPath(a) === foldPath(b);

async function resolveExactUnder(root: string, path: string): Promise<string> {
  const [realRoot, realPath] = await Promise.all([realpathNative(root), realpathNative(path)]);
  const rel = relative(realRoot, realPath);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return path;
  return join(root, rel);
}

/**
 * Resolves `path` to its exact on-disk casing and Unicode form relative to `root`, preserving
 * `root`'s own spelling (e.g. Windows 8.3 temp paths or macOS `/tmp`). No-op on Linux or when
 * `path === root` so full folder walks pay zero extra syscalls.
 */
export async function exactPathUnder(root: string, path: string): Promise<string> {
  if (!MAY_FOLD_CASE || path === root) return path;
  try {
    return await resolveExactUnder(root, path);
  } catch {
    return path;
  }
}

/**
 * True when a file still exists on disk at `path` with that exact casing and Unicode form.
 * On case-insensitive platforms, returns false if `path` only resolves via a different casing
 * (e.g. `"Harbour.md"` after renaming to `"harbour.md"`).
 */
export async function stillAtExactPath(path: string, root: string | null): Promise<boolean> {
  if (!(await statFile(path))) return false;
  if (!MAY_FOLD_CASE) return true;
  try {
    if (root !== null && path !== root) return (await resolveExactUnder(root, path)) === path;
    const [realParent, realFile] = await Promise.all([
      realpathNative(dirname(path)),
      realpathNative(path),
    ]);
    return relative(realParent, realFile) === basename(path);
  } catch (error) {
    return !isGone(error);
  }
}

const hasValidNumber = (number: string | null | undefined): number is string =>
  typeof number === "string" && number.length > 0 && number !== "0";

/**
 * Finds the existing live Document in the same Linked folder that `file` was renamed from when
 * only case or Unicode normalization changed (including a parent folder renamed in case).
 * Requires matching disk identity (`dev` + `ino`), or matching bytes' hash when identity is
 * unavailable/zero, and verifies the old path is no longer a separate exact-case file on disk
 * (keeping `"A.txt"` and `"a.txt"` separate on case-sensitive disks).
 */
export async function findCaseAliasRow(
  db: Database,
  file: { path: string; owner: { id: string; path: string } | null },
  hashed: HashedFile,
  identity: FileIdentity | null,
  removed: readonly FileRow[],
): Promise<FileRow | undefined> {
  if (!file.owner) return undefined;
  const owner = file.owner;
  const validIdentity = identity !== null && hasValidNumber(identity.number);
  const candidates = validIdentity
    ? db.all<FileRow>(
        `SELECT ${FILE_COLUMNS} FROM documents
         WHERE linked_folder_id = ? AND file_number = ? AND file_device = ?
           AND path <> ? AND deleted_at IS NULL`,
        [owner.id, identity.number, identity.device, file.path],
      )
    : db.all<FileRow>(
        `SELECT ${FILE_COLUMNS} FROM documents
         WHERE +linked_folder_id = ? AND content_hash = ?
           AND path <> ? AND deleted_at IS NULL`,
        [owner.id, hashed.contentHash, file.path],
      );

  const removedIds = new Set(removed.map((row) => row.id));
  const matches: FileRow[] = [];
  for (const row of candidates) {
    if (!isCaseOrFormAlias(row.path, file.path)) continue;
    if (!validIdentity && hasValidNumber(row.file_number)) continue;
    if (
      removedIds.has(row.id) ||
      !(await stillAtExactPath(row.path, owner.path).catch(() => true))
    ) {
      matches.push(row);
    }
  }
  if (matches.length === 1) return matches[0];
  const active = matches.filter((row) => row.file_status === "available");
  return active.length === 1 ? active[0] : undefined;
}

/** The Documents whose file went that had this identity: the same device, file number and creation time. */
export async function findSameFileGone(
  db: Database,
  path: string,
  identity: FileIdentity,
  removed: readonly FileRow[],
  maybeGone: (row: FileRow) => boolean,
  ownerPathOf: (row: FileRow) => string | null,
): Promise<FileRow[]> {
  const { device, number, createdNs } = identity;
  if (number === null || createdNs === null) return [];
  const found = new Map<string, FileRow>();
  for (const row of removed) {
    if (
      row.file_device === device &&
      row.file_number === number &&
      row.file_created_ns === createdNs
    ) {
      found.set(row.id, row);
    }
  }
  for (const row of db.all<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM documents
     WHERE file_number = ? AND file_device = ? AND file_created_ns = ? AND path <> ?
       AND deleted_at IS NULL`,
    [number, device, createdNs, path],
  )) {
    if (found.has(row.id)) continue;
    // Gone, though no event has said so yet; one still there is a second link to the file.
    if (
      row.file_status === "missing" ||
      (maybeGone(row) && !(await stillAtExactPath(row.path, ownerPathOf(row)).catch(() => true)))
    ) {
      found.set(row.id, row);
    }
  }
  return [...found.values()];
}
