import type { Dirent } from "node:fs";
import { lstat, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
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

export interface VerifiedMirroredFolder {
  readonly folderDev: bigint;
  readonly folderIno: bigint;
  readonly targetDev: bigint;
  readonly targetIno: bigint;
  readonly manifestDev: bigint;
  readonly manifestIno: bigint;
  readonly target: string;
  readonly files: ReadonlyArray<{
    readonly rel: string;
    readonly absPath: string;
    readonly entry: ManifestEntry;
  }>;
  readonly dirs: readonly string[];
}

/**
 * Verifies `folder` holds a real non-symlink mirrored copy owned wholly by `manifest`, capturing
 * device/inode identities and the exact verified file and subdirectory lists for TOCTOU-safe
 * bottom-up removal (#4392).
 */
export async function verifyManifestOwnsDirWithIds(
  folder: string,
  manifest: ManifestData,
): Promise<VerifiedMirroredFolder | null> {
  if (!isCandidateMirroredDir(manifest.libraryDir)) return null;
  if (!manifest.index) return null;

  let folderInfo: Awaited<ReturnType<typeof lstat>>;
  let manifestInfo: Awaited<ReturnType<typeof lstat>>;
  let targetInfo: Awaited<ReturnType<typeof lstat>>;
  const manifestPath = join(folder, MANIFEST_FILE);
  const target = join(folder, manifest.libraryDir);
  try {
    folderInfo = await lstat(folder, { bigint: true });
    manifestInfo = await lstat(manifestPath, { bigint: true });
    targetInfo = await lstat(target, { bigint: true });
  } catch {
    return null;
  }
  if (folderInfo.isSymbolicLink() || !folderInfo.isDirectory()) return null;
  if (manifestInfo.isSymbolicLink() || !manifestInfo.isFile()) return null;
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
  if (!(await fileMatchesManifest(indexPath, manifest.index.contentKey, manifest.index))) {
    return null;
  }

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
    readonly entry: ManifestEntry;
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
      if (rel === CONVERSATION_INDEX_FILE) {
        if (!manifest.index) return false;
        files.push({ rel, absPath: abs, entry: manifest.index });
        continue;
      }
      const expected = normalizedFiles.get(rel);
      if (!expected) return false;
      if (!(await fileMatchesManifest(abs, expected.contentKey, expected))) return false;
      files.push({ rel, absPath: abs, entry: expected });
    }
    return true;
  };

  if (!(await walk(target, ""))) return null;
  return {
    folderDev: BigInt(folderInfo.dev),
    folderIno: BigInt(folderInfo.ino),
    targetDev: BigInt(targetInfo.dev),
    targetIno: BigInt(targetInfo.ino),
    manifestDev: BigInt(manifestInfo.dev),
    manifestIno: BigInt(manifestInfo.ino),
    target,
    files,
    dirs,
  };
}

async function isSameRealDir(path: string, dev: bigint, ino: bigint): Promise<boolean> {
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
    if (!(await fileMatchesManifest(file.absPath, file.entry.contentKey, file.entry))) {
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
