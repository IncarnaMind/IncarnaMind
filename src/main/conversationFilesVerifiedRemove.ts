import { createHash } from "node:crypto";
import { type Dirent, constants as fsConstants } from "node:fs";
import { lstat, open, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
} from "../core/agents/conversationFilesFormat";
import {
  errorCode,
  fileMatchesManifest,
  isCandidateMirroredDir,
  isStrictlyInside,
  MANIFEST_FILE,
  type ManifestData,
  type ManifestEntry,
  toSafeSegments,
} from "./conversationFilesIo";
import type { MirrorRemovalResult } from "./conversationFilesSafe";
import { isListedCopyTemp } from "./conversationFilesWritePieces";

const INDEX_HEADER_BYTES = Buffer.from(CONVERSATION_INDEX_HEADER, "utf8");
const HASH_READ_FLAGS =
  fsConstants.O_RDONLY |
  (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0) |
  (typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0);

export interface VerifiedMirroredFolder {
  readonly folderDev: bigint;
  readonly folderIno: bigint;
  readonly targetDev: bigint;
  readonly targetIno: bigint;
  readonly manifestDev: bigint;
  readonly manifestIno: bigint;
  readonly target: string;
  /** Without `entry`, a copy being written or left part written (see `isListedCopyTemp`). */
  readonly files: ReadonlyArray<{
    readonly rel: string;
    readonly absPath: string;
    readonly entry?: ManifestEntry;
  }>;
  readonly dirs: readonly string[];
}

/**
 * Verifies a single regular non-symlink file against its manifest entry: fast-paths on exact
 * `(size, mtimeNs, ctimeNs, ino)`, and falls back to streaming SHA-256 verification when metadata
 * changed (e.g. backup restore, new Mac migration, `chmod`, or sync tools) while returning the
 * live stat identity for TOCTOU-safe removal (#4392).
 */
export async function verifyFileForOwnership(
  absPath: string,
  entry: ManifestEntry,
  requireIndexHeader: boolean,
): Promise<ManifestEntry | null> {
  if (await fileMatchesManifest(absPath, entry.contentKey, entry)) return entry;
  if (!entry.sha256) return null;
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(absPath);
  } catch {
    return null;
  }
  if (info.isSymbolicLink() || !info.isFile() || info.size !== entry.size) return null;
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(absPath, HASH_READ_FLAGS);
  } catch {
    return null;
  }
  try {
    const fdStat = await handle.stat({ bigint: true });
    if (!fdStat.isFile() || Number(fdStat.size) !== entry.size) return null;
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(64 * 1024);
    const prefix = requireIndexHeader ? Buffer.allocUnsafe(INDEX_HEADER_BYTES.length) : null;
    let prefixFilled = 0;
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > entry.size) return null;
      const chunk = buf.subarray(0, bytesRead);
      if (prefix && prefixFilled < prefix.length) {
        const take = Math.min(prefix.length - prefixFilled, chunk.length);
        chunk.copy(prefix, prefixFilled, 0, take);
        prefixFilled += take;
      }
      hash.update(chunk);
    }
    if (total !== entry.size) return null;
    if (prefix && (prefixFilled < prefix.length || !prefix.equals(INDEX_HEADER_BYTES))) {
      return null;
    }
    if (hash.digest("hex") !== entry.sha256) return null;
    return {
      ...entry,
      mtimeNs: fdStat.mtimeNs.toString(),
      ctimeNs: fdStat.ctimeNs.toString(),
      ino: fdStat.ino.toString(),
    };
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

/**
 * Verifies `folder` holds a real non-symlink mirrored copy owned wholly by `manifest`, capturing
 * device/inode identities and the exact verified file and subdirectory lists for TOCTOU-safe
 * bottom-up removal (#4392).
 */
export async function verifyManifestOwnsDirWithIds(
  folder: string,
  manifest: ManifestData,
  options?: { readonly requireManifestFile?: boolean },
): Promise<VerifiedMirroredFolder | null> {
  if (!isCandidateMirroredDir(manifest.libraryDir)) return null;
  if (!manifest.index) return null;
  const requireManifest = options?.requireManifestFile !== false;

  let folderInfo: Awaited<ReturnType<typeof lstat>>;
  let manifestInfo: Awaited<ReturnType<typeof lstat>> | null = null;
  let targetInfo: Awaited<ReturnType<typeof lstat>>;
  const manifestPath = join(folder, MANIFEST_FILE);
  const target = join(folder, manifest.libraryDir);
  try {
    folderInfo = await lstat(folder, { bigint: true });
    if (requireManifest) manifestInfo = await lstat(manifestPath, { bigint: true });
    targetInfo = await lstat(target, { bigint: true });
  } catch {
    return null;
  }
  if (folderInfo.isSymbolicLink() || !folderInfo.isDirectory()) return null;
  if (manifestInfo && (manifestInfo.isSymbolicLink() || !manifestInfo.isFile())) return null;
  if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) return null;

  let realFolder: string;
  let realTarget: string;
  try {
    realFolder = await realpath(folder);
    realTarget = await realpath(target);
  } catch {
    return null;
  }
  if (!isStrictlyInside(realFolder, realTarget)) return null;

  const indexPath = join(target, CONVERSATION_INDEX_FILE);
  const verifiedIndex = await verifyFileForOwnership(indexPath, manifest.index, true);
  if (!verifiedIndex) return null;

  const allowedDirs = new Set<string>();
  const normalizedFiles = new Map<string, ManifestEntry>();
  for (const [relPath, entry] of Object.entries(manifest.files)) {
    let segments: string[];
    try {
      segments = toSafeSegments(relPath);
    } catch {
      return null;
    }
    const norm = segments.join("/");
    normalizedFiles.set(norm, entry);
    for (let i = 1; i < segments.length; i += 1) {
      allowedDirs.add(segments.slice(0, i).join("/"));
    }
  }

  const files: Array<{
    readonly rel: string;
    readonly absPath: string;
    readonly entry?: ManifestEntry;
  }> = [];
  const dirs: string[] = [];

  const walk = async (absDir: string, relPrefix: string): Promise<boolean> => {
    let entries: Dirent[];
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch (error: unknown) {
      return errorCode(error) === "ENOENT";
    }
    for (const entry of entries) {
      const name = String(entry.name);
      const rel = relPrefix === "" ? name : `${relPrefix}/${name}`;
      const abs = join(absDir, name);
      if (entry.isSymbolicLink()) return false;
      if (entry.isDirectory()) {
        if (!allowedDirs.has(rel)) return false;
        if (!(await walk(abs, rel))) return false;
        dirs.push(rel);
        continue;
      }
      if (!entry.isFile()) return false;
      const temp = isListedCopyTemp(normalizedFiles, relPrefix, name);
      if (rel === CONVERSATION_INDEX_FILE || temp) {
        files.push({ rel, absPath: abs, ...(!temp && { entry: verifiedIndex }) });
        continue;
      }
      const expected = normalizedFiles.get(rel);
      if (!expected) return false;
      const verifiedFile = await verifyFileForOwnership(abs, expected, false);
      if (!verifiedFile) return false;
      files.push({ rel, absPath: abs, entry: verifiedFile });
    }
    return true;
  };

  if (!(await walk(target, ""))) return null;
  return {
    folderDev: BigInt(folderInfo.dev),
    folderIno: BigInt(folderInfo.ino),
    targetDev: BigInt(targetInfo.dev),
    targetIno: BigInt(targetInfo.ino),
    manifestDev: manifestInfo ? BigInt(manifestInfo.dev) : 0n,
    manifestIno: manifestInfo ? BigInt(manifestInfo.ino) : 0n,
    target,
    files,
    dirs,
  };
}

export async function isSameRealDir(path: string, dev: bigint, ino: bigint): Promise<boolean> {
  try {
    const info = await lstat(path, { bigint: true });
    return !info.isSymbolicLink() && info.isDirectory() && info.dev === dev && info.ino === ino;
  } catch {
    return false;
  }
}

async function ancestorsAreRealDirs(rootDir: string, relFile: string): Promise<boolean> {
  const parts = relFile.split("/");
  let current = rootDir;
  for (let i = 0; i < parts.length - 1; i += 1) {
    current = join(current, parts[i] ?? "");
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Removes ONLY the verified mirrored files, empty subdirectories (bottom-up via `rmdir`, never
 * `rm -rf`), and verified manifest file (#4392). Aborts with `"skipped"` without touching User
 * files or symlink targets if any directory, file, or manifest changed since verification.
 */
export async function removeVerifiedSubfolder(
  folder: string,
  verified: VerifiedMirroredFolder,
): Promise<MirrorRemovalResult> {
  if (!(await isSameRealDir(folder, verified.folderDev, verified.folderIno))) return "skipped";
  if (!(await isSameRealDir(verified.target, verified.targetDev, verified.targetIno))) {
    return "skipped";
  }

  for (const file of verified.files) {
    if (
      !(await isSameRealDir(folder, verified.folderDev, verified.folderIno)) ||
      !(await isSameRealDir(verified.target, verified.targetDev, verified.targetIno)) ||
      !(await ancestorsAreRealDirs(verified.target, file.rel))
    ) {
      return "skipped";
    }
    const { entry } = file;
    if (entry && !(await fileMatchesManifest(file.absPath, entry.contentKey, entry))) {
      const absent = await lstat(file.absPath)
        .then(() => false)
        .catch((error: unknown) => errorCode(error) === "ENOENT");
      if (!absent) return "skipped";
      continue;
    }
    try {
      await unlink(file.absPath);
    } catch (error: unknown) {
      if (errorCode(error) !== "ENOENT") return "skipped";
    }
  }

  for (const relDir of verified.dirs) {
    if (
      !(await isSameRealDir(folder, verified.folderDev, verified.folderIno)) ||
      !(await isSameRealDir(verified.target, verified.targetDev, verified.targetIno)) ||
      !(await ancestorsAreRealDirs(verified.target, relDir))
    ) {
      return "skipped";
    }
    const absDir = join(verified.target, relDir);
    try {
      const info = await lstat(absDir);
      if (info.isSymbolicLink() || !info.isDirectory()) return "skipped";
      await rmdir(absDir);
    } catch (error: unknown) {
      if (errorCode(error) !== "ENOENT") return "skipped";
    }
  }

  if (
    !(await isSameRealDir(folder, verified.folderDev, verified.folderIno)) ||
    !(await isSameRealDir(verified.target, verified.targetDev, verified.targetIno))
  ) {
    return "skipped";
  }
  try {
    await rmdir(verified.target);
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") return "skipped";
  }

  if (!(await isSameRealDir(folder, verified.folderDev, verified.folderIno))) return "skipped";
  const manifestPath = join(folder, MANIFEST_FILE);
  try {
    const info = await lstat(manifestPath, { bigint: true });
    if (
      info.isSymbolicLink() ||
      !info.isFile() ||
      info.dev !== verified.manifestDev ||
      info.ino !== verified.manifestIno
    ) {
      return "skipped";
    }
    await unlink(manifestPath);
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") return "skipped";
  }

  return "removed";
}
