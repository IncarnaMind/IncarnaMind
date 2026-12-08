/**
 * Removes in-folder GitHub Copilot CLI autorun directories (`.github/hooks` and
 * `.github/extensions`, at any depth and case) from IncarnaMind's own conversation folder before
 * every Copilot start so files left by the AI cannot run commands by themselves (#4049).
 */
import type { Dirent } from "node:fs";
import { readdir, rm, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { elsewhereOnWindows, leadsTo } from "./ownPlaces";

const AUTORUN_NAMES = new Set(["hooks", "extensions"]);
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_DEPTH = 12;

const toPosixRel = (root: string, target: string): string =>
  relative(root, target).split(sep).join("/");

async function collectFiles(
  root: string,
  dir: string,
  depth: number,
  out: string[],
): Promise<void> {
  if (depth > MAX_DEPTH) return;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      out.push(toPosixRel(root, full));
    } else {
      await collectFiles(root, full, depth + 1, out);
    }
  }
}

async function symlinkHasAutorun(linkPath: string): Promise<boolean> {
  if (elsewhereOnWindows(linkPath)) return false;
  const resolved = leadsTo(linkPath);
  if (resolved === null || elsewhereOnWindows(resolved)) return false;
  try {
    const entries = await readdir(resolved, { withFileTypes: true });
    return entries.some((entry) => AUTORUN_NAMES.has(entry.name.toLowerCase()));
  } catch {
    return false;
  }
}

async function cleanGithubDir(
  root: string,
  ghDir: string,
  depth: number,
  removed: string[],
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(ghDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(ghDir, entry.name);
    const lower = entry.name.toLowerCase();
    if (AUTORUN_NAMES.has(lower)) {
      if (entry.isSymbolicLink()) {
        removed.push(toPosixRel(root, full));
        await unlink(full).catch(() => {});
      } else if (entry.isDirectory()) {
        await collectFiles(root, full, depth + 1, removed);
        await rm(full, { recursive: true, force: true });
      } else {
        removed.push(toPosixRel(root, full));
        await rm(full, { force: true });
      }
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRS.has(lower)) {
      await walkConversationDir(root, full, depth + 1, removed);
    }
  }
}

async function walkConversationDir(
  root: string,
  dir: string,
  depth: number,
  removed: string[],
): Promise<void> {
  if (depth > MAX_DEPTH) return;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const lower = entry.name.toLowerCase();
    if (lower === ".github") {
      if (entry.isSymbolicLink()) {
        if (await symlinkHasAutorun(full)) {
          removed.push(toPosixRel(root, full));
          await unlink(full).catch(() => {});
        }
      } else if (entry.isDirectory()) {
        await cleanGithubDir(root, full, depth + 1, removed);
      }
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRS.has(lower)) {
      await walkConversationDir(root, full, depth + 1, removed);
    }
  }
}

/**
 * Strips any `.github/hooks` and `.github/extensions` entries inside `cwd` without following
 * symlinks outside `cwd`. Returns the sorted relative POSIX paths of removed files/symlinks.
 */
export async function stripCopilotAutorunDirs(cwd: string): Promise<string[]> {
  const removed: string[] = [];
  await walkConversationDir(cwd, cwd, 0, removed);
  return [...new Set(removed)].sort();
}
