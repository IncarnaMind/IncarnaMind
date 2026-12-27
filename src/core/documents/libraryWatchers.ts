/**
 * Manages active folder watchers for Linked folders and standalone-file folders in `library.ts`,
 * including on-demand focus/wake checks (`checkNow`) and clean shutdown (#4407).
 */
import { basename, dirname, join } from "node:path";
import type { Database } from "../storage";
import { pathKey } from "./batchFound";
import { iCloudStubTarget, isLegacyCopy, isPathHere, kindOf, relativePath } from "./files";
import { insideRange } from "./libraryHelpers";
import { createSoonLooks } from "./soonLooks";
import type { FolderFailureKind, FolderWatcher, WatchFolder } from "./watcher";
import type { TreeSnapshot, UnreadableDir } from "./watchSweep";

export interface WatchedLinkedFolder {
  id: string;
  path: string;
  paused: number;
}

export interface LibraryWatchersOptions<Row extends WatchedLinkedFolder> {
  db: Database;
  dataDir: string;
  watch: WatchFolder;
  readsTimedByWriter: (path: string) => boolean;
  isClosed: () => boolean;
  folderRow: (id: string) => Row | undefined;
  liveFolders: () => Row[];
  unavailableFolderIds: () => string[];
  ignoreOf: (row: Row) => (relative: string) => boolean;
  ownsPath: (row: Row, path: string) => boolean;
  ownerOf: (path: string, rows: Row[]) => Row | undefined;
  inAppsFolder: (path: string) => boolean;
  onUnreadable: (folderId: string | null, code: string, kind?: FolderFailureKind) => void;
  onReadable: (folderId: string | null) => void;
  request: (change: { folders?: Iterable<string>; paths?: Iterable<string> }) => void;
}

export function createLibraryWatchers<Row extends WatchedLinkedFolder>(
  opts: LibraryWatchersOptions<Row>,
) {
  const watchers = new Map<string, FolderWatcher>();
  const singleWatchers = new Map<string, FolderWatcher>();
  const singleWatchesFailed = new Set<string>();

  const singlesIn = (folder: string): string[] => {
    const [from, to] = insideRange(folder);
    return opts.db
      .all<{ path: string; linked_folder_id: string | null }>(
        `SELECT path, linked_folder_id FROM documents
         WHERE deleted_at IS NULL AND path >= ? AND path < ?`,
        [from, to],
      )
      .filter(
        (row) => row.linked_folder_id === null && pathKey(dirname(row.path)) === pathKey(folder),
      )
      .map((row) => row.path);
  };

  const start = (id: string, willWalkWhole = false): void => {
    const row = opts.folderRow(id);
    if (opts.isClosed() || !row || row.paused || watchers.has(row.id)) return;
    const ignore = opts.ignoreOf(row);
    const skipApps = !opts.inAppsFolder(row.path);
    const watcher = opts.watch(
      row.path,
      {
        onChange(paths) {
          const current = opts.folderRow(row.id);
          if (!current || current.paused) return;
          const relevant: string[] = [];
          for (const path of paths) {
            if (!opts.ownsPath(row, path) || opts.readsTimedByWriter(path)) continue;
            if (basename(path) === ".obsidian") {
              const parent = dirname(path);
              if (opts.ownsPath(row, parent) && !ignore(relativePath(row.path, parent))) {
                relevant.push(parent);
              }
              continue;
            }
            if (iCloudStubTarget(basename(path)) || !ignore(relativePath(row.path, path))) {
              relevant.push(path);
            }
          }
          if (relevant.length > 0) opts.request({ paths: relevant });
        },
        onError() {
          watchers.delete(row.id);
          opts.request({ folders: [row.id] });
        },
      },
      {
        shouldSkip: (rel) =>
          !iCloudStubTarget(basename(rel)) &&
          (ignore(rel) || (skipApps && opts.inAppsFolder(join(row.path, rel)))),
        onUnreadable: (code, kind) => opts.onUnreadable(row.id, code, kind),
        onReadable: () => opts.onReadable(row.id),
        ...(willWalkWhole && { deferBaseline: true }),
      },
    );
    watchers.set(row.id, watcher);
  };

  const stop = (id: string): void => {
    watchers.get(id)?.close();
    watchers.delete(id);
  };

  const watchSingles = (): void => {
    if (opts.isClosed()) return;
    const linked = opts.liveFolders();
    const wanted = new Set<string>();
    for (const { path } of opts.db.all<{ path: string }>(
      `SELECT path FROM documents
       WHERE deleted_at IS NULL AND linked_folder_id IS NULL AND file_status <> 'unavailable'`,
    )) {
      if (isPathHere(path) && !isLegacyCopy(opts.dataDir, path) && !opts.ownerOf(path, linked)) {
        wanted.add(dirname(path));
      }
    }
    for (const [folder, watcher] of singleWatchers) {
      if (wanted.has(folder)) continue;
      watcher.close();
      singleWatchers.delete(folder);
    }
    for (const folder of wanted) {
      if (singleWatchers.has(folder) || singleWatchesFailed.has(folder)) continue;
      const watcher = opts.watch(
        folder,
        {
          onChange(paths) {
            const relevant = paths
              .flatMap((path) => {
                if (path === folder) return singlesIn(folder);
                return dirname(path) === folder && kindOf(path) ? [path] : [];
              })
              .filter((path) => !opts.readsTimedByWriter(path));
            if (relevant.length > 0) opts.request({ paths: relevant });
          },
          onError() {
            if (singleWatchers.get(folder) === watcher) singleWatchers.delete(folder);
            singleWatchesFailed.add(folder);
          },
        },
        {
          recursive: false,
          onUnreadable: (code, kind) => opts.onUnreadable(null, code, kind),
          onReadable: () => opts.onReadable(null),
        },
      );
      if (!singleWatchesFailed.has(folder)) singleWatchers.set(folder, watcher);
    }
  };

  const takeFailedSinglePaths = (): string[] => {
    const paths = [...singleWatchesFailed].flatMap(singlesIn);
    singleWatchesFailed.clear();
    return paths;
  };

  const checkNow = (): void => {
    if (opts.isClosed()) return;
    const fallbackFolders = new Set<string>(opts.unavailableFolderIds());
    for (const [id, watcher] of watchers) {
      const row = opts.folderRow(id);
      if (!row || row.paused) continue;
      if (watcher.checkNow) watcher.checkNow();
      else fallbackFolders.add(id);
    }
    const fallbackPaths = takeFailedSinglePaths();
    for (const [folder, watcher] of singleWatchers) {
      if (watcher.checkNow) watcher.checkNow();
      else fallbackPaths.push(...singlesIn(folder));
    }
    if (fallbackFolders.size > 0 || fallbackPaths.length > 0) {
      opts.request({ folders: fallbackFolders, paths: fallbackPaths });
    }
  };

  const soonLooks = createSoonLooks(
    (id) => (opts.unavailableFolderIds().includes(id) ? (opts.folderRow(id)?.path ?? null) : null),
    (id) => opts.request({ folders: [id] }),
  );

  const closeAll = (): void => {
    soonLooks.close();
    for (const id of [...watchers.keys()]) stop(id);
    for (const watcher of singleWatchers.values()) watcher.close();
    singleWatchers.clear();
  };

  /** A file the folder's watcher still waits on is left to it, read once it has settled. */
  const settling = (id: string, path: string): boolean =>
    watchers.get(id)?.waiting?.(path) ?? false;

  const settlingPaths = (): string[] =>
    [...watchers.values(), ...singleWatchers.values()].flatMap(
      (watcher) => watcher.waitingPaths?.() ?? [],
    );

  const seedSnapshot = (
    id: string,
    snapshot: TreeSnapshot | null,
    unreadableDirs?: readonly UnreadableDir[],
    skippedPaths?: ReadonlySet<string>,
  ): void => {
    watchers.get(id)?.seedSnapshot?.(snapshot, unreadableDirs, skippedPaths);
  };

  return {
    start,
    stop,
    watchSingles,
    takeFailedSinglePaths,
    checkNow,
    closeAll,
    settling,
    settlingPaths,
    seedSnapshot,
    lookSoon: soonLooks.start,
  };
}

/** Logs folder listing or watch failures once per `(folderId, code)` without paths until recovery. */
export function createUnreadableLogger() {
  const logged = new Set<string>();
  return {
    log(folderId: string | null, code: string, kind: FolderFailureKind = "list"): void {
      const key = `${folderId ?? "single"}:${code}`;
      if (logged.has(key)) return;
      logged.add(key);
      const action = kind === "watch" ? "could not watch folder" : "could not list folder";
      console.warn(
        folderId
          ? `Linked folder ${folderId}: ${action} (${code}).`
          : `Watched folder: ${action} (${code}).`,
      );
    },
    clear(folderId: string | null): void {
      const prefix = `${folderId ?? "single"}:`;
      for (const key of logged) if (key.startsWith(prefix)) logged.delete(key);
    },
  };
}
