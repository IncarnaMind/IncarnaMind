/**
 * Removes in-folder GitHub Copilot CLI autorun directories (`.github/hooks` and
 * `.github/extensions`, at any depth and case) from IncarnaMind's own conversation folder before
 * every Copilot start so files left by the AI cannot run commands by themselves (#4049).
 */
import type { Dirent } from "node:fs";
import { readdir, rm, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { elsewhereOnWindows, leadsTo, pathKey, realOf, within } from "./ownPlaces";

const AUTORUN_NAMES = new Set(["hooks", "extensions"]);
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_DEPTH = 64;

const toPosixRel = (root: string, target: string): string =>
  relative(root, target).split(sep).join("/");

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

async function unlinkOrMissing(target: string): Promise<boolean> {
  try {
    await unlink(target);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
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
    throw error;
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
  try {
    const entries = await readdir(resolved, { withFileTypes: true });
    return entries.some((entry) => AUTORUN_NAMES.has(entry.name.toLowerCase()));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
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
  let entries: Dirent[];
  try {
    entries = await readdir(ghDir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  for (const entry of entries) {
    signal?.throwIfAborted();
    const full = join(ghDir, entry.name);
    const lower = entry.name.toLowerCase();
    if (AUTORUN_NAMES.has(lower)) {
      if (entry.isSymbolicLink()) {
        if (await unlinkOrMissing(full)) removed.push(toPosixRel(root, full));
      } else if (entry.isDirectory()) {
        const files: string[] = [];
        await collectFiles(root, full, depth + 1, files, signal);
        await rm(full, { recursive: true, force: true });
        if (files.length > 0) removed.push(...files);
        else removed.push(toPosixRel(root, full));
      } else {
        if (await unlinkOrMissing(full)) removed.push(toPosixRel(root, full));
      }
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRS.has(lower)) {
      await walkConversationDir(root, realRoot, full, depth + 1, removed, signal);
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
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  for (const entry of entries) {
    signal?.throwIfAborted();
    const full = join(dir, entry.name);
    const lower = entry.name.toLowerCase();
    if (lower === ".github") {
      if (entry.isSymbolicLink()) {
        if (await shouldUnlinkGithubSymlink(realRoot, full, signal)) {
          if (await unlinkOrMissing(full)) removed.push(toPosixRel(root, full));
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
