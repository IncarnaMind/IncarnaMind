/**
 * Case-only and Unicode-form path alias detection for Linked folders on case-insensitive disks
 * (macOS APFS/HFS+, Windows NTFS). Runs only for newly appeared or single-path events, never on
 * unchanged files during a full folder walk.
 */
import { realpath } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { Database } from "../storage";
import { mapWithConcurrency } from "./batchFound";
import {
  type FileIdentity,
  type FoundFile,
  type HashedFile,
  isGone,
  isLegacyCopy,
  nameAt,
  statFile,
} from "./files";
import { goneWithName, savedAgain } from "./libraryHelpers";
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

export const identityKey = (identity: FileIdentity | null | undefined): string | null =>
  identity && hasValidNumber(identity.number) && identity.createdNs !== null
    ? `${identity.device}:${identity.number}:${identity.createdNs}`
    : null;

export const rowIdentityKey = (
  row: Pick<FileRow, "file_device" | "file_number" | "file_created_ns">,
): string | null =>
  row.file_device !== null && hasValidNumber(row.file_number) && row.file_created_ns !== null
    ? `${row.file_device}:${row.file_number}:${row.file_created_ns}`
    : null;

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
  if (!hasValidNumber(number) || createdNs === null) return [];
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

export interface MatchContext {
  db: Database;
  dataDir: string;
  maybeGone: (row: FileRow) => boolean;
  ownerPathOf: (row: FileRow) => string | null;
}

const byNameAndAge = (path: string) => {
  const name = basename(path);
  return (a: FileRow, b: FileRow) =>
    Number(nameAt(b.path) === name) - Number(nameAt(a.path) === name) ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id);
};

/**
 * The Document a newly appeared file is, moved: one with the same content whose file went, in
 * this pass (`removed`) or earlier (missing or a legacy copy). When several gone Documents share
 * the content, prefers the one with matching disk identity (`dev` + `ino` + birth time), and
 * never steals a Document whose stored identity belongs to another file in the same scan.
 */
export async function findMovedDocument(
  ctx: MatchContext,
  contentHash: string,
  path: string,
  identity: FileIdentity | null,
  removed: readonly FileRow[],
  reservedIdentities: ReadonlySet<string>,
  single = false,
): Promise<FileRow | undefined> {
  const { db, dataDir, maybeGone, ownerPathOf } = ctx;
  const myKey = identityKey(identity);
  const isReserved = (row: FileRow): boolean => {
    const key = rowIdentityKey(row);
    return key !== null && key !== myKey && reservedIdentities.has(key);
  };
  const compare = byNameAndAge(path);

  const inPass = removed.filter(
    (row) =>
      row.content_hash === contentHash && (!single || !row.linked_folder_id) && !isReserved(row),
  );
  if (myKey !== null) {
    const exactInPass = inPass.filter((row) => rowIdentityKey(row) === myKey).sort(compare);
    if (exactInPass[0]) return exactInPass[0];
  } else if (inPass.length > 0) {
    return [...inPass].sort(compare)[0];
  }

  const inPassIds = new Set(inPass.map((row) => row.id));
  const dbCandidates = db
    .all<FileRow>(
      `SELECT ${FILE_COLUMNS} FROM documents
       WHERE content_hash = ? AND path <> ? AND deleted_at IS NULL
         ${single ? "AND linked_folder_id IS NULL" : ""}`,
      [contentHash, path],
    )
    .filter((row) => !inPassIds.has(row.id) && !isReserved(row));

  const combined = [...inPass, ...dbCandidates].sort((a, b) => {
    const idDiff =
      Number(myKey !== null && rowIdentityKey(b) === myKey) -
      Number(myKey !== null && rowIdentityKey(a) === myKey);
    if (idDiff !== 0) return idDiff;
    const passDiff = Number(inPassIds.has(b.id)) - Number(inPassIds.has(a.id));
    if (passDiff !== 0) return passDiff;
    return compare(a, b);
  });

  for (const row of combined) {
    if (inPassIds.has(row.id)) return row;
    if (single && isLegacyCopy(dataDir, row.path)) continue;
    if (row.file_status === "missing" || isLegacyCopy(dataDir, row.path)) return row;
    if (!maybeGone(row) && (single || row.linked_folder_id !== null)) continue;
    if (!(await stillAtExactPath(row.path, ownerPathOf(row)).catch(() => true))) return row;
  }
  return undefined;
}

/**
 * The Document a newly appeared file is, moved and edited (#389, #604), once its content matched
 * none: first by disk identity, then by name and creation/modified time among recently gone files.
 */
export async function findEditedDocument(
  ctx: MatchContext,
  file: Pick<FoundFile, "path" | "kind" | "size" | "mtimeMs">,
  identity: FileIdentity | null,
  removed: readonly FileRow[],
  missingBefore: ReadonlySet<string>,
  twins: ReadonlySet<string>,
  single = false,
  skipIdentity = false,
): Promise<FileRow | undefined> {
  const { db, dataDir, maybeGone, ownerPathOf } = ctx;
  if (!identity) return undefined;
  const fits = (row: FileRow) =>
    row.kind === file.kind &&
    !isLegacyCopy(dataDir, row.path) &&
    (!single || !row.linked_folder_id);
  let candidates = skipIdentity
    ? []
    : (await findSameFileGone(db, file.path, identity, removed, maybeGone, ownerPathOf)).filter(
        fits,
      );
  const named =
    candidates.length === 0 ? goneWithName(db, file.path, removed, missingBefore).filter(fits) : [];
  if (named.length > 0) candidates = savedAgain(file, identity, named, twins);
  const [match] = candidates;
  if (!match || candidates.length > 1) return undefined;
  return match;
}

/**
 * Reads disk identities once for all candidate newly-appeared files in a scan so equal-content
 * matching never lets one file steal a Document whose identity belongs to another file in the scan.
 */
export async function reserveScanIdentities(
  db: Database,
  candidates: readonly { path: string }[],
  hasRemoved: boolean,
  identify: (path: string) => Promise<FileIdentity | null>,
  isClosed: () => boolean,
): Promise<Set<string>> {
  const scanIdentities = new Set<string>();
  if (
    candidates.length > 1 &&
    (hasRemoved || db.get("SELECT 1 FROM documents WHERE purged_at IS NULL LIMIT 1") !== undefined)
  ) {
    await mapWithConcurrency(candidates, 8, async (file) => {
      if (isClosed()) return;
      const key = identityKey(await identify(file.path));
      if (key) scanIdentities.add(key);
    });
  }
  return scanIdentities;
}

export interface ClaimTarget {
  row: FileRow;
  kind: "copy" | "live" | "waiting";
}

/**
 * Picks which existing Document a newly appeared file belongs to, in order of certainty:
 * handed copy at path, live case/form alias, unchanged waiting file at this path with matching
 * disk identity, live Document with this file's disk identity, waiting Document from an unlinked
 * folder (at path, by disk identity, then by content), and finally a moved or edited live/missing
 * Document.
 */
export async function findClaimTarget(
  ctx: MatchContext,
  file: Pick<FoundFile, "path" | "kind" | "size" | "mtimeMs"> & {
    owner: { id: string; path: string } | null;
  },
  hashed: HashedFile,
  identity: FileIdentity | null,
  removed: readonly FileRow[],
  missingBefore: ReadonlySet<string>,
  twins: ReadonlySet<string>,
  reserved: ReadonlySet<string>,
  helpers: {
    handedCopy: () => FileRow | undefined;
    inPlace: () => FileRow | undefined;
    byContent: () => Promise<FileRow | undefined>;
  },
): Promise<ClaimTarget | undefined> {
  const copy = helpers.handedCopy();
  if (copy) return { row: copy, kind: "copy" };
  const alias = await findCaseAliasRow(ctx.db, file, hashed, identity, removed);
  if (alias) return { row: alias, kind: "live" };
  const inPlace = helpers.inPlace();
  const myKey = identityKey(identity);
  if (inPlace && myKey !== null && rowIdentityKey(inPlace) === myKey) {
    return { row: inPlace, kind: "waiting" };
  }
  const sameFiles = identity
    ? await findSameFileGone(ctx.db, file.path, identity, removed, ctx.maybeGone, ctx.ownerPathOf)
    : [];
  const sameContent = sameFiles
    .filter((row) => row.content_hash === hashed.contentHash)
    .sort(byNameAndAge(file.path))[0];
  if (sameContent) return { row: sameContent, kind: "live" };
  const sameEdited = sameFiles.filter(
    (row) => row.kind === file.kind && !isLegacyCopy(ctx.dataDir, row.path),
  );
  if (sameEdited.length === 1 && sameEdited[0]) return { row: sameEdited[0], kind: "live" };
  const waiting = inPlace ?? (await helpers.byContent());
  if (waiting) return { row: waiting, kind: "waiting" };
  const moved =
    (await findMovedDocument(ctx, hashed.contentHash, file.path, identity, removed, reserved)) ??
    (await findEditedDocument(ctx, file, identity, removed, missingBefore, twins, false, true));
  return moved ? { row: moved, kind: "live" } : undefined;
}
