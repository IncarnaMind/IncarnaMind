import type { Dirent } from "node:fs";
import { lstat, readdir, realpath, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "./conversationFilesIo";
import { isStrictlyInside } from "./conversationFilesSafe";

async function unlinkSafe(full: string): Promise<boolean> {
  try {
    await unlink(full);
    return true;
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

async function sameParentDir(dir: string, expectedRealDir: string): Promise<boolean> {
  try {
    const info = await lstat(dir);
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
    return (await realpath(dir)) === expectedRealDir;
  } catch {
    return false;
  }
}

/**
 * Prunes unexpected files, symlinks, and folders inside `library/` without following symlinks,
 * revalidating `lstat` and real-path containment right before every descent and removal (#4392).
 */
export async function pruneUnexpected(
  dir: string,
  relPrefix: string,
  wantedFiles: ReadonlySet<string>,
  wantedDirs: ReadonlySet<string>,
  maybeYield?: () => Promise<void>,
  realMirrorRoot?: string,
  expectedRealDir?: string,
): Promise<boolean> {
  let realDir: string;
  try {
    const dirInfo = await lstat(dir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return false;
    realDir = await realpath(dir);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
  const realRoot = realMirrorRoot ?? realDir;
  if (expectedRealDir !== undefined && realDir !== expectedRealDir) return false;
  if (realDir !== realRoot && !isStrictlyInside(realRoot, realDir)) return false;

  let changed = false;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
  for (let i = 0; i < entries.length; i += 1) {
    if (maybeYield && i > 0 && i % 64 === 0) await maybeYield();
    const entry = entries[i];
    if (!entry) continue;
    const rel = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
    // A file we laid out needs nothing here: fileMatchesManifest lstats it right after, and three
    // syscalls in turn for each of 2,000 files made an unchanged request slow (#4392).
    if (entry.isFile() && wantedFiles.has(rel)) continue;
    if (!(await sameParentDir(dir, realDir))) return changed;
    const full = join(dir, entry.name);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(full);
    } catch (error: unknown) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw error;
    }
    if (info.isSymbolicLink()) {
      if (await unlinkSafe(full)) changed = true;
      continue;
    }
    if (info.isDirectory()) {
      let realChild: string;
      try {
        realChild = await realpath(full);
      } catch (error: unknown) {
        const code = errorCode(error);
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        throw error;
      }
      if (!isStrictlyInside(realRoot, realChild)) continue;
      if (!wantedDirs.has(rel)) {
        // Re-check immediately before recursive removal so a last-instant symlink swap only unlinks.
        const fresh = await lstat(full).catch(() => null);
        if (!fresh) continue;
        if (fresh.isSymbolicLink()) {
          if (await unlinkSafe(full)) changed = true;
          continue;
        }
        if (fresh.isDirectory()) {
          const freshReal = await realpath(full).catch(() => null);
          if (!freshReal || !isStrictlyInside(realRoot, freshReal)) continue;
          await rm(full, { recursive: true, force: true });
          changed = true;
        } else if (await unlinkSafe(full)) {
          changed = true;
        }
      } else if (
        await pruneUnexpected(full, rel, wantedFiles, wantedDirs, maybeYield, realRoot, realChild)
      ) {
        changed = true;
      }
    } else if (!wantedFiles.has(rel)) {
      if (await unlinkSafe(full)) changed = true;
    }
  }
  return changed;
}
