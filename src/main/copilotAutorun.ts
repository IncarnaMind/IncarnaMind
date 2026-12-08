/**
 * Removes in-folder GitHub Copilot CLI autorun directories (`.github/hooks` and
 * `.github/extensions`, at any depth and disk-folded spelling) from IncarnaMind's own conversation
 * folder before every Copilot start (#4049).
 */
import type { BigIntStats, Dirent } from "node:fs";
import { lstat, readdir, rm, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { elsewhereOnWindows, leadsTo, pathKey, realOf, within } from "./ownPlaces";

const AUTORUN_NAMES = new Set(["hooks", "extensions"]);
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_DEPTH = 64;

const toPosixRel = (root: string, target: string): string =>
  relative(root, target).split(sep).join("/") || ".";

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

const isMissingOrNotDir = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const sameDiskEntry = (a: BigIntStats | null, b: BigIntStats | null): boolean =>
  a !== null && b !== null && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;

/** Raised when an entry inside the conversation folder cannot be inspected or removed. */
export class AutorunCleanupError extends Error {
  readonly relativePath: string;

  constructor(relativePath: string, cause: unknown) {
    super(`Could not clean ${relativePath}`, { cause });
    this.name = "AutorunCleanupError";
    this.relativePath = relativePath;
  }
}

async function lstatOrMissing(
  root: string,
  target: string,
  reportedPath?: string,
): Promise<BigIntStats | null> {
  try {
    return await lstat(target, { bigint: true });
  } catch (error) {
    if (isMissingOrNotDir(error)) return null;
    throw new AutorunCleanupError(reportedPath ?? toPosixRel(root, target), error);
  }
}

async function unlinkOrMissing(root: string, target: string): Promise<boolean> {
  try {
    await unlink(target);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw new AutorunCleanupError(toPosixRel(root, target), error);
  }
}

async function removeTree(root: string, target: string): Promise<void> {
  try {
    await rm(target, { recursive: true, force: true });
  } catch (error) {
    throw new AutorunCleanupError(toPosixRel(root, target), error);
  }
}

async function collectFiles(
  root: string,
  dir: string,
  depth: number,
  out: string[],
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (depth > MAX_DEPTH) return;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw new AutorunCleanupError(toPosixRel(root, dir), error);
  }
  for (const entry of entries) {
    signal?.throwIfAborted();
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      out.push(toPosixRel(root, full));
    } else {
      await collectFiles(root, full, depth + 1, out, signal);
    }
  }
}

async function shouldUnlinkGithubSymlink(
  root: string,
  realRoot: string,
  linkPath: string,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  if (elsewhereOnWindows(linkPath)) return true;
  const resolved = leadsTo(linkPath);
  if (resolved === null || elsewhereOnWindows(resolved)) return true;
  const confined =
    pathKey(resolved) === pathKey(realRoot) ||
    within(pathKey(realRoot), pathKey(resolved)) !== null;
  // Never enumerate targets outside the conversation folder; unlink escaping `.github` links outright.
  if (!confined) return true;
  const linkRel = toPosixRel(root, linkPath);
  for (const name of AUTORUN_NAMES) {
    signal?.throwIfAborted();
    if ((await lstatOrMissing(root, join(resolved, name), linkRel)) !== null) return true;
  }
  try {
    const entries = await readdir(resolved, { withFileTypes: true });
    return entries.some((entry) => AUTORUN_NAMES.has(entry.name.toLowerCase()));
  } catch (error) {
    if (isMissingOrNotDir(error)) return false;
    throw new AutorunCleanupError(toPosixRel(root, linkPath), error);
  }
}

async function removeAutorunEntry(
  root: string,
  full: string,
  kind: { isSymlink: boolean; isDir: boolean },
  depth: number,
  removed: string[],
  signal?: AbortSignal,
): Promise<void> {
  if (kind.isSymlink) {
    if (await unlinkOrMissing(root, full)) removed.push(toPosixRel(root, full));
  } else if (kind.isDir) {
    const files: string[] = [];
    await collectFiles(root, full, depth + 1, files, signal);
    await removeTree(root, full);
    if (files.length > 0) {
      for (const file of files) removed.push(file);
    } else {
      removed.push(toPosixRel(root, full));
    }
  } else {
    if (await unlinkOrMissing(root, full)) removed.push(toPosixRel(root, full));
  }
}

async function cleanGithubDir(
  root: string,
  realRoot: string,
  ghDir: string,
  depth: number,
  removed: string[],
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  // Ask the disk for canonical `hooks` and `extensions` directories first so filesystem folding
  // (e.g. APFS folding `hookſ` to `hooks`) matches by device and inode without matching hard links
  // to regular files (non-directory folded names are removed via the canonical path below).
  const canonicalDirStats: BigIntStats[] = [];
  for (const name of AUTORUN_NAMES) {
    const stat = await lstatOrMissing(root, join(ghDir, name));
    if (stat?.isDirectory()) canonicalDirStats.push(stat);
  }
  let entries: Dirent[];
  try {
    entries = await readdir(ghDir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw new AutorunCleanupError(toPosixRel(root, ghDir), error);
  }
  for (const entry of entries) {
    signal?.throwIfAborted();
    const full = join(ghDir, entry.name);
    const lower = entry.name.toLowerCase();
    let isAutorun = AUTORUN_NAMES.has(lower);
    if (
      !isAutorun &&
      canonicalDirStats.length > 0 &&
      entry.isDirectory() &&
      !entry.isSymbolicLink()
    ) {
      const entryStat = await lstatOrMissing(root, full);
      isAutorun = canonicalDirStats.some((stat) => sameDiskEntry(entryStat, stat));
    }
    if (isAutorun) {
      await removeAutorunEntry(
        root,
        full,
        { isSymlink: entry.isSymbolicLink(), isDir: entry.isDirectory() },
        depth,
        removed,
        signal,
      );
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRS.has(lower)) {
      await walkConversationDir(root, realRoot, full, depth + 1, removed, signal);
    }
  }
  // Fallback for filesystems that report `ino === 0n`: remove any canonical entry still present.
  for (const name of AUTORUN_NAMES) {
    signal?.throwIfAborted();
    const canonical = join(ghDir, name);
    const leftover = await lstatOrMissing(root, canonical);
    if (leftover !== null) {
      await removeAutorunEntry(
        root,
        canonical,
        { isSymlink: leftover.isSymbolicLink(), isDir: leftover.isDirectory() },
        depth,
        removed,
        signal,
      );
    }
  }
}

async function walkConversationDir(
  root: string,
  realRoot: string,
  dir: string,
  depth: number,
  removed: string[],
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (depth > MAX_DEPTH) return;
  const rawCanonicalGh = await lstatOrMissing(root, join(dir, ".github"));
  const canonicalGh =
    rawCanonicalGh !== null && (rawCanonicalGh.isDirectory() || rawCanonicalGh.isSymbolicLink())
      ? rawCanonicalGh
      : null;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw new AutorunCleanupError(toPosixRel(root, dir), error);
  }
  let matchedCanonicalGh = false;
  for (const entry of entries) {
    signal?.throwIfAborted();
    const full = join(dir, entry.name);
    const lower = entry.name.toLowerCase();
    let isGithub = lower === ".github";
    if (!isGithub && canonicalGh !== null) {
      const entryStat = await lstatOrMissing(root, full);
      isGithub = sameDiskEntry(entryStat, canonicalGh);
    }
    if (isGithub) {
      matchedCanonicalGh = true;
      if (entry.isSymbolicLink()) {
        if (await shouldUnlinkGithubSymlink(root, realRoot, full, signal)) {
          if (await unlinkOrMissing(root, full)) removed.push(toPosixRel(root, full));
        }
      } else if (entry.isDirectory()) {
        await cleanGithubDir(root, realRoot, full, depth + 1, removed, signal);
      }
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRS.has(lower)) {
      await walkConversationDir(root, realRoot, full, depth + 1, removed, signal);
    }
  }
  if (!matchedCanonicalGh && canonicalGh !== null) {
    const canonical = join(dir, ".github");
    if (canonicalGh.isSymbolicLink()) {
      if (await shouldUnlinkGithubSymlink(root, realRoot, canonical, signal)) {
        if (await unlinkOrMissing(root, canonical)) removed.push(toPosixRel(root, canonical));
      }
    } else if (canonicalGh.isDirectory()) {
      await cleanGithubDir(root, realRoot, canonical, depth + 1, removed, signal);
    }
  }
}

export interface StripCopilotAutorunOptions {
  signal?: AbortSignal;
  /** Receives each confirmed removed path as cleanup runs so callers can still report partial cleanup on error. */
  removed?: string[];
}

/**
 * Strips any `.github/hooks` and `.github/extensions` entries inside `cwd` without following
 * symlinks outside `cwd`. Returns the sorted relative POSIX paths of removed files/directories/links.
 */
export async function stripCopilotAutorunDirs(
  cwd: string,
  options?: StripCopilotAutorunOptions,
): Promise<string[]> {
  const removed = options?.removed ?? [];
  const realRoot = realOf(cwd) ?? cwd;
  await walkConversationDir(cwd, realRoot, cwd, 0, removed, options?.signal);
  return [...new Set(removed)].sort();
}
