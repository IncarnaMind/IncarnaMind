/**
 * Lightweight metadata snapshots and directory-mtime diffing used by `fsWatchFolder` to catch
 * changes that the OS file watcher delayed or dropped (macOS `fseventsd` stalls, network or
 * iCloud drives) without turning unreadable folders into false deletions (#4407).
 */
import type { Dirent, Stats } from "node:fs";
import { lstat, opendir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorCodeOf, isGone, isInside, relativePath } from "./files";

const STAT_CONCURRENCY = 32;
/** Directories modified within this window are re-listed even if mtimeMs matches (coarse clocks). */
const HOT_DIR_MS = 2_000;

export interface TreeScanOptions {
  recursive: boolean;
  shouldSkip?: (relativePath: string) => boolean;
  isCancelled: () => boolean;
}

export interface TreeSnapshot {
  /** Device + inode identity of the root directory, used to detect replaced folders (#4407). */
  rootId: string;
  /** Absolute file path -> `"f:<size>:<mtimeMs>"`. */
  files: Map<string, string>;
  /** Absolute directory path -> `mtimeMs` from `lstat`. */
  dirs: Map<string, number>;
}

export interface UnreadableDir {
  path: string;
  code: string;
}

export type TreeScanResult =
  | { kind: "cancelled" }
  | { kind: "gone" }
  | { kind: "unreadable"; code: string }
  | { kind: "ok"; snapshot: TreeSnapshot; unreadableDirs: UnreadableDir[] };

export type DirScanResult = TreeScanResult | { kind: "unchanged"; unreadableDirs: UnreadableDir[] };

const fileSignature = (info: Stats) => `f:${info.size}:${info.mtimeMs}`;

async function probeRoot(root: string): Promise<Stats | "gone" | { unreadable: string }> {
  try {
    const info = await lstat(root);
    if (!info.isDirectory()) return "gone";
    // Its permissions, or the system's privacy settings, can close it and leave its times alone.
    await (await opendir(root)).close();
    return info;
  } catch (error) {
    return isGone(error) ? "gone" : { unreadable: errorCodeOf(error) };
  }
}

async function statInBatches(
  paths: readonly string[],
  isCancelled: () => boolean,
  onStat: (path: string, info: Stats) => void,
  onError?: (path: string, error: unknown) => void,
): Promise<boolean> {
  for (let offset = 0; offset < paths.length; offset += STAT_CONCURRENCY) {
    if (isCancelled()) return false;
    const batch = paths.slice(offset, offset + STAT_CONCURRENCY);
    await Promise.all(
      batch.map(async (path) => {
        try {
          onStat(path, await lstat(path));
        } catch (error) {
          onError?.(path, error);
        }
      }),
    );
  }
  return !isCancelled();
}

/**
 * Full metadata snapshot under `root` (or directly in `root` when `recursive` is false).
 * Returns `"gone"` only when `root` is absent (`ENOENT`/`ENOTDIR`) or not a directory; returns
 * `"unreadable"` on any other root error, and lists unreadable subfolders in `unreadableDirs`.
 */
export async function scanTreeSnapshot(
  root: string,
  options: TreeScanOptions,
): Promise<TreeScanResult> {
  const probed = await probeRoot(root);
  if (probed === "gone") return { kind: "gone" };
  if ("unreadable" in probed) return { kind: "unreadable", code: probed.unreadable };
  if (options.isCancelled()) return { kind: "cancelled" };

  const files = new Map<string, string>();
  const dirs = new Map<string, number>([[root, probed.mtimeMs]]);
  const unreadableDirs: UnreadableDir[] = [];
  const filesToStat: string[] = [];
  const dirsToStat: string[] = [];
  const queue: { abs: string; rel: string }[] = [{ abs: root, rel: "" }];

  while (queue.length > 0) {
    if (options.isCancelled()) return { kind: "cancelled" };
    const current = queue.shift();
    if (!current) break;
    let entries: Dirent[];
    try {
      entries = await readdir(current.abs, { withFileTypes: true });
    } catch (error) {
      if (current.abs === root) {
        return isGone(error) ? { kind: "gone" } : { kind: "unreadable", code: errorCodeOf(error) };
      }
      if (!isGone(error)) unreadableDirs.push({ path: current.abs, code: errorCodeOf(error) });
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (options.shouldSkip?.(rel)) continue;
      const abs = join(current.abs, entry.name);
      if (entry.isDirectory()) {
        if (options.recursive) {
          queue.push({ abs, rel });
          dirsToStat.push(abs);
        }
      } else if (entry.isFile()) {
        filesToStat.push(abs);
      } else {
        try {
          const info = await lstat(abs);
          if (info.isDirectory()) {
            if (options.recursive) {
              dirs.set(abs, info.mtimeMs);
              queue.push({ abs, rel });
            }
          } else if (info.isFile()) {
            files.set(abs, fileSignature(info));
          }
        } catch {
          // Gone meanwhile or unreadable.
        }
      }
    }
  }

  const okDirs = await statInBatches(dirsToStat, options.isCancelled, (path, info) => {
    if (info.isDirectory()) dirs.set(path, info.mtimeMs);
  });
  if (!okDirs) return { kind: "cancelled" };

  const okFiles = await statInBatches(filesToStat, options.isCancelled, (path, info) => {
    if (info.isFile()) files.set(path, fileSignature(info));
  });
  if (!okFiles) return { kind: "cancelled" };

  return {
    kind: "ok",
    snapshot: { rootId: `${probed.dev}:${probed.ino}`, files, dirs },
    unreadableDirs,
  };
}

function removeSubtree(snapshot: TreeSnapshot, dir: string): void {
  for (const existingDir of [...snapshot.dirs.keys()]) {
    if (isInside(dir, existingDir)) snapshot.dirs.delete(existingDir);
  }
  for (const existingFile of [...snapshot.files.keys()]) {
    if (isInside(dir, existingFile)) snapshot.files.delete(existingFile);
  }
}

/**
 * Fast directory-mtime check against `previous`: stats only tracked directories and returns
 * `"unchanged"` when none changed (zero `readdir` or file `lstat` calls). When any directory's
 * `mtimeMs` changed or is within `HOT_DIR_MS`, re-lists only the affected subtrees.
 */
export async function scanChangedDirs(
  root: string,
  previous: TreeSnapshot,
  options: TreeScanOptions,
): Promise<DirScanResult> {
  const probed = await probeRoot(root);
  if (probed === "gone") return { kind: "gone" };
  if ("unreadable" in probed) return { kind: "unreadable", code: probed.unreadable };
  if (options.isCancelled()) return { kind: "cancelled" };

  const rootId = `${probed.dev}:${probed.ino}`;
  if (previous.rootId !== rootId) return scanTreeSnapshot(root, options);

  const nowMs = Date.now();
  const changedDirs: { path: string; mtimeMs: number }[] = [];
  const removedDirs: string[] = [];
  const unreadableDirs: UnreadableDir[] = [];

  const prevRootMtime = previous.dirs.get(root);
  if (prevRootMtime !== probed.mtimeMs || nowMs - probed.mtimeMs < HOT_DIR_MS) {
    changedDirs.push({ path: root, mtimeMs: probed.mtimeMs });
  }

  const subDirs = [...previous.dirs.keys()].filter((dir) => dir !== root);
  const okSubs = await statInBatches(
    subDirs,
    options.isCancelled,
    (dir, info) => {
      if (!info.isDirectory()) {
        removedDirs.push(dir);
        return;
      }
      const prev = previous.dirs.get(dir);
      if (prev !== info.mtimeMs || nowMs - info.mtimeMs < HOT_DIR_MS) {
        changedDirs.push({ path: dir, mtimeMs: info.mtimeMs });
      }
    },
    (dir, error) => {
      if (isGone(error)) removedDirs.push(dir);
      else unreadableDirs.push({ path: dir, code: errorCodeOf(error) });
    },
  );
  if (!okSubs) return { kind: "cancelled" };
  if (changedDirs.length === 0 && removedDirs.length === 0) {
    return { kind: "unchanged", unreadableDirs };
  }

  const next: TreeSnapshot = {
    rootId,
    files: new Map(previous.files),
    dirs: new Map(previous.dirs),
  };
  for (const dir of removedDirs) removeSubtree(next, dir);

  const visited = new Set<string>();
  const queue = [...changedDirs];
  const filesToStat: string[] = [];
  const newDirsToStat: string[] = [];

  while (queue.length > 0) {
    if (options.isCancelled()) return { kind: "cancelled" };
    const current = queue.shift();
    if (!current || visited.has(current.path)) continue;
    visited.add(current.path);

    let entries: Dirent[];
    try {
      entries = await readdir(current.path, { withFileTypes: true });
    } catch (error) {
      if (current.path === root) {
        return isGone(error) ? { kind: "gone" } : { kind: "unreadable", code: errorCodeOf(error) };
      }
      if (isGone(error)) removeSubtree(next, current.path);
      else unreadableDirs.push({ path: current.path, code: errorCodeOf(error) });
      continue;
    }

    next.dirs.set(current.path, current.mtimeMs);
    const seenFiles = new Set<string>();
    const seenSubDirs = new Set<string>();
    const baseRel = current.path === root ? "" : relativePath(root, current.path);

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
      if (options.shouldSkip?.(rel)) continue;
      const abs = join(current.path, entry.name);
      if (entry.isDirectory()) {
        if (!options.recursive) continue;
        seenSubDirs.add(abs);
        if (!next.dirs.has(abs)) newDirsToStat.push(abs);
      } else if (entry.isFile()) {
        seenFiles.add(abs);
        filesToStat.push(abs);
      } else {
        try {
          const info = await lstat(abs);
          if (info.isDirectory()) {
            if (!options.recursive) continue;
            seenSubDirs.add(abs);
            if (!next.dirs.has(abs)) queue.push({ path: abs, mtimeMs: info.mtimeMs });
          } else if (info.isFile()) {
            seenFiles.add(abs);
            next.files.set(abs, fileSignature(info));
          }
        } catch {
          // Gone meanwhile or unreadable.
        }
      }
    }

    for (const file of [...next.files.keys()]) {
      if (dirname(file) === current.path && !seenFiles.has(file)) next.files.delete(file);
    }
    for (const dir of [...next.dirs.keys()]) {
      if (dir !== current.path && dirname(dir) === current.path && !seenSubDirs.has(dir)) {
        removeSubtree(next, dir);
      }
    }

    if (newDirsToStat.length > 0) {
      const batch = newDirsToStat.splice(0);
      const okNew = await statInBatches(batch, options.isCancelled, (dir, info) => {
        if (info.isDirectory()) queue.push({ path: dir, mtimeMs: info.mtimeMs });
      });
      if (!okNew) return { kind: "cancelled" };
    }
  }

  const okFiles = await statInBatches(filesToStat, options.isCancelled, (path, info) => {
    if (info.isFile()) next.files.set(path, fileSignature(info));
  });
  if (!okFiles) return { kind: "cancelled" };

  return { kind: "ok", snapshot: next, unreadableDirs };
}

/**
 * Paths added, modified (different size or mtime), or deleted between two snapshots.
 * Entries under `skipDirs` (unreadable subfolders) are never reported as deleted.
 */
export function diffTreeSnapshots(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  skipDirs: readonly string[] = [],
): string[] {
  const skipped = (path: string) => skipDirs.some((dir) => isInside(dir, path));
  const changed: string[] = [];
  for (const [path, signature] of after) {
    if (before.get(path) !== signature) changed.push(path);
  }
  for (const path of before.keys()) {
    if (!after.has(path) && !skipped(path)) changed.push(path);
  }
  return changed;
}

/**
 * Self-throttling delay until the next safety-net sweep, scaled from measured cost so total CPU
 * stays inside one budget regardless of folder size or count.
 */
export function nextSweepDelayMs(
  costMs: number,
  {
    minMs,
    idleMs,
    maxMs,
    idleStreak,
    budget = 0.002,
  }: { minMs: number; idleMs: number; maxMs: number; idleStreak: number; budget?: number },
): number {
  const safeCost = Math.max(0, costMs);
  if (idleStreak <= 0) {
    return Math.min(maxMs, Math.max(minMs, Math.round(safeCost / Math.max(budget * 5, 0.01))));
  }
  const backedOff = Math.min(idleMs, minMs * 2 ** Math.min(idleStreak, 4));
  return Math.min(maxMs, Math.max(backedOff, Math.round(safeCost / budget)));
}
