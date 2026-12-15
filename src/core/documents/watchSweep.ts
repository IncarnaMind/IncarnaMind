/**
 * Lightweight metadata snapshot and diff used by `fsWatchFolder` to catch changes that the OS
 * file watcher delayed or dropped (for example macOS `fseventsd` stalls under load, or network
 * and iCloud drives that emit no OS events) (#4407).
 */
import type { Dirent, Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

const STAT_CONCURRENCY = 32;

export interface TreeScanOptions {
  recursive: boolean;
  shouldSkip?: (relativePath: string) => boolean;
  isCancelled: () => boolean;
}

const fileSignature = (info: Stats) => `f:${info.size}:${info.mtimeMs}`;

/**
 * Lists files under `root` (or directly in `root` when `recursive` is false) as `path -> signature`
 * from metadata only (`lstat`, never reading contents). Returns `"gone"` when `root` itself cannot
 * be read or is no longer a directory.
 */
export async function scanTreeSnapshot(
  root: string,
  options: TreeScanOptions,
): Promise<Map<string, string> | "gone" | "cancelled"> {
  let rootInfo: Stats;
  try {
    rootInfo = await lstat(root);
  } catch {
    return "gone";
  }
  if (!rootInfo.isDirectory()) return "gone";
  if (options.isCancelled()) return "cancelled";

  const files = new Map<string, string>();
  const toStat: string[] = [];
  const dirs: { abs: string; rel: string }[] = [{ abs: root, rel: "" }];

  while (dirs.length > 0) {
    if (options.isCancelled()) return "cancelled";
    const current = dirs.shift();
    if (!current) break;
    let entries: Dirent[];
    try {
      entries = await readdir(current.abs, { withFileTypes: true });
    } catch {
      if (current.abs === root) return "gone";
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (options.shouldSkip?.(rel)) continue;
      const abs = join(current.abs, entry.name);
      if (entry.isDirectory()) {
        if (options.recursive) dirs.push({ abs, rel });
      } else if (entry.isFile()) {
        toStat.push(abs);
      } else {
        // Some network / FUSE filesystems leave d_type unknown: fall back to lstat.
        try {
          const info = await lstat(abs);
          if (info.isDirectory()) {
            if (options.recursive) dirs.push({ abs, rel });
          } else if (info.isFile()) {
            files.set(abs, fileSignature(info));
          }
        } catch {
          // Gone meanwhile or unreadable.
        }
      }
    }
  }

  for (let offset = 0; offset < toStat.length; offset += STAT_CONCURRENCY) {
    if (options.isCancelled()) return "cancelled";
    const batch = toStat.slice(offset, offset + STAT_CONCURRENCY);
    await Promise.all(
      batch.map(async (path) => {
        try {
          const info = await lstat(path);
          if (info.isFile()) files.set(path, fileSignature(info));
        } catch {
          // Gone meanwhile or unreadable.
        }
      }),
    );
  }
  return options.isCancelled() ? "cancelled" : files;
}

/** Paths added, modified (different size or mtime), or deleted between two snapshots. */
export function diffTreeSnapshots(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const changed: string[] = [];
  for (const [path, signature] of after) {
    if (before.get(path) !== signature) changed.push(path);
  }
  for (const path of before.keys()) {
    if (!after.has(path)) changed.push(path);
  }
  return changed;
}

/**
 * Self-throttling delay until the next safety-net sweep, scaled from the last sweep's measured
 * duration so background CPU stays under ~1% even for 20,000-file folders while small folders
 * remain responsive.
 */
export function nextSweepDelayMs(
  elapsedMs: number,
  {
    minMs,
    idleMs,
    maxMs,
    idleStreak,
  }: { minMs: number; idleMs: number; maxMs: number; idleStreak: number },
): number {
  const safeElapsed = Math.max(0, elapsedMs);
  if (idleStreak <= 0) {
    return Math.min(maxMs, Math.max(minMs, Math.round(safeElapsed * 50)));
  }
  const backedOff = Math.min(idleMs, minMs * 2 ** Math.min(idleStreak, 3));
  return Math.min(maxMs, Math.max(backedOff, Math.round(safeElapsed * 100)));
}
