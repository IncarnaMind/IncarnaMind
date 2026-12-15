/**
 * Manages active folder watchers for Linked folders and standalone-file folders in `library.ts`,
 * including on-demand focus/wake checks (`checkNow`) and clean shutdown (#4407).
 */
import { basename, dirname, join } from "node:path";
import type { Database } from "../storage";
import { iCloudStubTarget, isLegacyCopy, kindOf, relativePath } from "./files";
import type { FolderWatcher, WatchFolder } from "./watcher";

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
  request: (change: { folders?: Iterable<string>; paths?: Iterable<string> }) => void;
}

export function createLibraryWatchers<Row extends WatchedLinkedFolder>(
  opts: LibraryWatchersOptions<Row>,
) {
  const watchers = new Map<string, FolderWatcher>();
  const singleWatchers = new Map<string, FolderWatcher>();
  const singleWatchesFailed = new Set<string>();

  const singlesIn = (folder: string): string[] =>
    opts.db
      .all<{ path: string }>(
        `SELECT path FROM documents WHERE deleted_at IS NULL AND linked_folder_id IS NULL`,
      )
      .map((row) => row.path)
      .filter((path) => dirname(path) === folder);

  const start = (id: string): void => {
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
          const relevant = paths.filter((path) => {
            if (!opts.ownsPath(row, path) || opts.readsTimedByWriter(path)) return false;
            if (iCloudStubTarget(basename(path))) return true;
            return !ignore(relativePath(row.path, path));
          });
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
      if (!isLegacyCopy(opts.dataDir, path) && !opts.ownerOf(path, linked)) {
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
        { recursive: false },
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

  const closeAll = (): void => {
    for (const id of [...watchers.keys()]) stop(id);
    for (const watcher of singleWatchers.values()) watcher.close();
    singleWatchers.clear();
  };

  return { start, stop, watchSingles, takeFailedSinglePaths, checkNow, closeAll };
}
