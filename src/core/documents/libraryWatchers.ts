/**
 * Manages active folder watchers for Linked folders and standalone-file folders in `library.ts`,
 * including on-demand focus/wake checks (`checkNow`) and clean shutdown (#4407).
 */
import { basename, dirname, join } from "node:path";
import type { Database } from "../storage";
import { pathKey } from "./batchFound";
import {
  errorCodeOf,
  type FoundFile,
  iCloudStubTarget,
  isGone,
  isInside,
  isLegacyCopy,
  kindOf,
  relativePath,
  statFile,
  walk,
} from "./files";
import { insideRange } from "./libraryHelpers";
import type { FolderFailureKind, FolderWatcher, WatchFolder } from "./watcher";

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
        onUnreadable: (code, kind) => opts.onUnreadable(row.id, code, kind),
        onReadable: () => opts.onReadable(row.id),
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

  const closeAll = (): void => {
    for (const id of [...watchers.keys()]) stop(id);
    for (const watcher of singleWatchers.values()) watcher.close();
    singleWatchers.clear();
  };

  return { start, stop, watchSingles, takeFailedSinglePaths, checkNow, closeAll };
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

/**
 * Walks `parts` of one Linked folder during a reconciliation pass, never marking Documents missing
 * when the root or a subfolder exists but cannot be listed (#4407).
 */
export async function walkLinkedFolderParts<
  Row extends WatchedLinkedFolder,
  Doc extends { path: string },
>(
  row: Row,
  parts: readonly string[],
  ctx: {
    ignore: (relative: string) => boolean;
    skip?: (path: string) => boolean;
    detectDataless: boolean;
    downloading: boolean;
    isClosed: () => boolean;
    documentsUnder: (part: string) => Doc[];
    known: Map<string, Doc>;
    found: Map<string, FoundFile & { owner: Row | null }>;
    placeholders: Map<string, number>;
    wasPlaceholder: Set<string>;
    notRead: Set<string>;
    scanned: Set<string>;
    onUnreadable: (folderId: string, code: string) => void;
    onReadable: (folderId: string) => void;
    onRootUnreachable: () => void;
  },
): Promise<void> {
  let sawUnreadable = false;
  for (const part of parts) {
    const partKnown: Doc[] = [];
    for (const document of ctx.documentsUnder(part)) {
      if (!ctx.skip?.(document.path)) {
        ctx.known.set(document.path, document);
        partKnown.push(document);
      }
    }
    let files: FoundFile[] = [];
    let unread: string[] = [];
    let unreadableDirs: { path: string; code: string }[] = [];
    try {
      ({
        files,
        unsupported: unread,
        unreadableDirs,
      } = await walk(part, {
        root: row.path,
        ignore: ctx.ignore,
        ...(ctx.skip && { skip: ctx.skip }),
        detectDataless: ctx.detectDataless,
      }));
    } catch (error) {
      if (ctx.isClosed()) return;
      if (part === row.path) {
        for (const doc of partKnown) ctx.known.delete(doc.path);
        ctx.scanned.delete(row.id);
        if (!isGone(error)) ctx.onUnreadable(row.id, errorCodeOf(error));
        ctx.onRootUnreachable();
        return;
      }
      if (!isGone(error)) {
        for (const doc of partKnown) ctx.known.delete(doc.path);
        ctx.onUnreadable(row.id, errorCodeOf(error));
        sawUnreadable = true;
        continue;
      }
    }
    if (ctx.isClosed()) return;
    const unreadablePaths = unreadableDirs.map((dir) => dir.path);
    for (const dir of unreadableDirs) {
      ctx.onUnreadable(row.id, dir.code);
      sawUnreadable = true;
    }
    const insideUnreadable = (path: string) => unreadablePaths.some((dir) => isInside(dir, path));
    if (unreadablePaths.length > 0) {
      for (const doc of partKnown) {
        if (insideUnreadable(doc.path)) ctx.known.delete(doc.path);
      }
    }
    for (const path of ctx.placeholders.keys()) {
      if (!isInside(part, path) || insideUnreadable(path)) continue;
      ctx.wasPlaceholder.add(path);
      ctx.placeholders.delete(path);
    }
    for (const path of ctx.notRead) {
      if (isInside(part, path) && !insideUnreadable(path)) ctx.notRead.delete(path);
    }
    for (const path of unread) ctx.notRead.add(path);
    for (const file of files) {
      if (!file.onlineOnly || ctx.known.has(file.path)) {
        ctx.found.set(file.path, { ...file, owner: row });
      } else if (!ctx.downloading) {
        ctx.placeholders.set(file.path, file.size);
      } else if (await statFile(file.path).catch(() => undefined)) {
        ctx.found.set(file.path, { ...file, onlineOnly: false, owner: row });
      } else {
        ctx.placeholders.set(file.path, file.size);
      }
    }
  }
  if (!sawUnreadable && parts[0] === row.path) ctx.onReadable(row.id);
}
