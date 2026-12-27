/**
 * Watching a Linked folder while the app runs, with `fs.watch` in recursive
 * mode: Node 24 supports it on macOS (FSEvents), Windows
 * (ReadDirectoryChangesW) and Linux (inotify on each folder, set up by Node),
 * so no dependency is needed. A folder holding files added on their own is
 * watched without what is below it.
 *
 * On macOS, `fseventsd` can stall event delivery for 10–30+ seconds under heavy disk load and
 * `FSWatcher.close()` (`uv__fsevents_close`) synchronously blocks the thread while waiting on the
 * daemon (#4407). On Linux, Node's JS `recursive_watch.js` throws synchronous `EACCES`/`EPERM`/
 * `ENOTDIR` inside `FSEvent._handle.onchange` when a watched root or subfolder turns unreadable.
 * On Windows, libuv looks up each changed file's long name on the disk before it calls back
 * (#4184). We host `fs.watch` on one unref'd worker thread so none of these stalls the main
 * process and per-folder Linux watch faults stay isolated from the core process and sibling
 * folders, and pair `fs.watch` with one shared CPU-budgeted sweep scheduler across all watched
 * folders (plus coalesced `checkNow()` on window focus/activate/wake).
 *
 * Events come in bursts (an editor saving, a download being written), and
 * name a path without saying what happened to it. Each path is reported once
 * it has settled (`./settle`), so a file still being written is read once it
 * is complete. What changed is for the caller to work out.
 */
import { join } from "node:path";
import { isInside, type OnlineOnlyCheck } from "./files";
import { createResilientOsWatch } from "./osWatchRetry";
import { createSettler, lookAt } from "./settle";
import { type ScheduledSweepTask, type SweepMode, sharedSweepScheduler } from "./sweepScheduler";
import {
  diffTreeSnapshots,
  scanChangedDirs,
  scanTreeSnapshot,
  type TreeSnapshot,
  type UnreadableDir,
} from "./watchSweep";

export interface WatchListener {
  /** Paths (absolute) that changed and have settled: files or folders, there or gone. */
  onChange(paths: string[]): void;
  /**
   * The watcher failed or overflowed, so events may have been missed: the
   * caller reconciles the whole folder. The watcher has stopped.
   */
  onError(error: unknown): void;
}

export interface FolderWatcher {
  close(): void;
  /** Requests a coalesced safety-net check for changes the OS watcher may have missed (#4407). */
  checkNow?(): void;
  /** Whether a change at `path` waits to be reported, as a file still being written. */
  waiting?(path: string): boolean;
  /** Every path whose change waits to be reported. */
  waitingPaths?(): string[];
  /** Syncs the watcher's metadata picture with a full tree walk the caller already performed. */
  seedSnapshot?(
    snapshot: TreeSnapshot | null,
    unreadableDirs?: readonly UnreadableDir[],
    skippedPaths?: ReadonlySet<string>,
  ): void;
}

export type FolderFailureKind = "list" | "watch";

export interface WatchOptions {
  /** Whether what is in its folders, at any depth, is watched too. Defaults to true. */
  recursive?: boolean;
  /** Relative POSIX paths to skip during periodic metadata sweeps (ignored folders, data dir). */
  shouldSkip?: (relativePath: string) => boolean;
  /** Called when a sweep cannot list a folder (`"list"`) or the OS watch faults (`"watch"`). */
  onUnreadable?: (code: string, kind?: FolderFailureKind) => void;
  /** Called once a full sweep lists the root cleanly with no unreadable subfolders. */
  onReadable?: () => void;
  /** Caller is about to walk the whole root and will call `seedSnapshot`; skip the redundant baseline walk. */
  deferBaseline?: boolean;
}

/** Starts watching a folder, at any depth unless `recursive` is false. */
export type WatchFolder = (
  root: string,
  listener: WatchListener,
  options?: WatchOptions,
) => FolderWatcher;

/**
 * How long after a watch starts its folder is reported as changed once, whatever was heard. macOS
 * can drop the change to a file written just before a watch began (the folder had been read
 * already, and the OS says nothing of the loss), so a change made while the watch was starting
 * would stay unseen until the next start (#4352).
 */
const START_LOOK_MS = 2000;

/**
 * Watches with `fs.watch`, reporting each path once it has settled for `settleMs`, the whole
 * folder once `lookMs` after it started, and catching delayed or dropped events through one
 * process-wide CPU-budgeted sweep scheduler.
 */
export function fsWatchFolder(
  settleMs: number,
  {
    lookMs = START_LOOK_MS,
    onlineOnly = { detectDataless: process.platform === "darwin" },
  }: { lookMs?: number; onlineOnly?: OnlineOnlyCheck } = {},
): WatchFolder {
  const minSweepMs = Math.max(150, settleMs * 4);
  return (root, listener, options = {}) => {
    let closed = false;
    let startLook: ReturnType<typeof setTimeout> | undefined;
    let snapshot: TreeSnapshot | null = null;
    let baselineAttempted = false;
    let scheduled = false;
    let wasGone = false;
    let rootUnreadable = false;
    let sweeping = false;
    let sawActivity = false;
    const touchedDuringSweep = new Set<string>();
    const unreadableDirPaths = new Set<string>();
    const recursive = options.recursive ?? true;

    const settler = createSettler(
      settleMs,
      (path, signature) => {
        if (sweeping) touchedDuringSweep.add(path);
        if (snapshot) {
          if (signature === "gone") snapshot.files.delete(path);
          else if (signature.startsWith("f:")) snapshot.files.set(path, signature);
        }
        listener.onChange([path]);
      },
      (path) => lookAt(path, onlineOnly),
    );

    const touched = (path: string, initialSignature?: string) => {
      if (closed) return;
      sawActivity = true;
      sharedSweepScheduler.notifyActivity();
      if (sweeping) touchedDuringSweep.add(path);
      settler.touched(path, initialSignature);
    };

    const reportUnreadable = (dirs: readonly UnreadableDir[]) => {
      for (const dir of dirs) options.onUnreadable?.(dir.code);
    };

    const noteRootUnreadable = (code: string) => {
      const newly = !rootUnreadable;
      rootUnreadable = true;
      options.onUnreadable?.(code);
      // The library looks once, to say the folder can't be read; its Documents are kept.
      if (newly) listener.onChange([root]);
    };

    const osWatch = createResilientOsWatch({
      root,
      recursive,
      settleMs,
      isClosed: () => closed,
      isKnownUnreadable: () => rootUnreadable || unreadableDirPaths.size > 0,
      onEvent(filename) {
        // No name: something changed, but not said where. Look at the whole folder.
        touched(filename ? join(root, filename) : root);
      },
      onUnreadable: (code) => options.onUnreadable?.(code, "watch"),
      onProbeGone() {
        const hadSnapshot = snapshot !== null;
        snapshot = null;
        wasGone = true;
        if (hadSnapshot) listener.onChange([root]);
      },
      onProbeUnreadable(code) {
        noteRootUnreadable(code);
      },
    });

    const runSweep = async (mode: SweepMode): Promise<{ changed: boolean }> => {
      if (closed) return { changed: false };
      sweeping = true;
      touchedDuringSweep.clear();
      const scanOpts = {
        recursive,
        shouldSkip: options.shouldSkip,
        isCancelled: () => closed,
      };
      const needFull =
        mode === "full" ||
        snapshot === null ||
        rootUnreadable ||
        unreadableDirPaths.size > 0 ||
        !osWatch.isActive();
      const scanned =
        needFull || snapshot === null
          ? await scanTreeSnapshot(root, scanOpts)
          : await scanChangedDirs(root, snapshot, scanOpts);
      sweeping = false;
      if (closed || scanned.kind === "cancelled") return { changed: false };
      if (mode === "full") baselineAttempted = true;
      if (scanned.kind === "unreadable") {
        // Keep the prior snapshot intact: a failed listing never implies files were deleted.
        osWatch.clearRetry();
        noteRootUnreadable(scanned.code);
        return { changed: false };
      }
      if (scanned.kind === "unchanged") {
        reportUnreadable(scanned.unreadableDirs);
        return { changed: false };
      }
      if (scanned.kind === "gone") {
        const hadSnapshot = snapshot !== null;
        snapshot = null;
        wasGone = true;
        rootUnreadable = false;
        unreadableDirPaths.clear();
        osWatch.close();
        if (hadSnapshot) listener.onChange([root]);
        return { changed: hadSnapshot };
      }
      reportUnreadable(scanned.unreadableDirs);
      const currentUnreadable = new Set(scanned.unreadableDirs.map((dir) => dir.path));
      // A folder closed by chmod changes no folder's times, and only some systems send an event.
      const newlyUnreadable = [...currentUnreadable].filter((dir) => !unreadableDirPaths.has(dir));
      const recoveredDirs: string[] = [];
      for (const prev of [...unreadableDirPaths]) {
        if (!currentUnreadable.has(prev)) {
          unreadableDirPaths.delete(prev);
          recoveredDirs.push(prev);
        }
      }
      for (const dir of currentUnreadable) unreadableDirPaths.add(dir);
      const wasRootUnreadable = rootUnreadable;
      rootUnreadable = false;
      if (scanned.unreadableDirs.length > 0) {
        osWatch.clearRetry();
      } else {
        if (needFull) options.onReadable?.();
        osWatch.onCleanSweep(scanned.snapshot.rootId);
      }
      if (wasRootUnreadable) {
        snapshot = scanned.snapshot;
        listener.onChange([root]);
        return { changed: true };
      }
      if (snapshot === null) {
        snapshot = scanned.snapshot;
        if (wasGone) {
          wasGone = false;
          listener.onChange([root]);
          return { changed: true };
        }
        return { changed: touchedDuringSweep.size > 0 };
      }
      const skipPaths = [...currentUnreadable];
      const insideSkipped = (path: string) => skipPaths.some((dir) => isInside(dir, path));
      const changed = diffTreeSnapshots(snapshot.files, scanned.snapshot.files, skipPaths);
      for (const [path, signature] of scanned.snapshot.files) {
        if (!touchedDuringSweep.has(path) && !settler.waiting(path)) {
          snapshot.files.set(path, signature);
        }
      }
      for (const path of [...snapshot.files.keys()]) {
        if (
          !scanned.snapshot.files.has(path) &&
          !insideSkipped(path) &&
          !touchedDuringSweep.has(path) &&
          !settler.waiting(path)
        ) {
          snapshot.files.delete(path);
        }
      }
      snapshot.rootId = scanned.snapshot.rootId;
      for (const [dir, mtimeMs] of scanned.snapshot.dirs) snapshot.dirs.set(dir, mtimeMs);
      for (const dir of [...snapshot.dirs.keys()]) {
        if (!scanned.snapshot.dirs.has(dir) && !insideSkipped(dir)) snapshot.dirs.delete(dir);
      }
      const toTouch = changed.filter(
        (path) => !touchedDuringSweep.has(path) && !settler.waiting(path),
      );
      for (const path of toTouch) touched(path, scanned.snapshot.files.get(path) ?? "gone");
      const lookAgain = [...recoveredDirs, ...newlyUnreadable];
      if (lookAgain.length > 0) listener.onChange(lookAgain);
      return { changed: toTouch.length > 0 || lookAgain.length > 0 };
    };

    const sweepTask: ScheduledSweepTask = {
      run: runSweep,
      minSweepMs,
      needsBaseline: () => !baselineAttempted && !closed,
      consumeActivity: () => {
        const had = sawActivity;
        sawActivity = false;
        return had;
      },
    };

    const ensureScheduled = () => {
      if (closed || scheduled) return;
      scheduled = true;
      sharedSweepScheduler.add(sweepTask);
    };

    const seedSnapshot: NonNullable<FolderWatcher["seedSnapshot"]> = (
      incoming,
      incomingUnreadable = [],
      skippedPaths,
    ) => {
      if (closed) return;
      if (!incoming) {
        ensureScheduled();
        return;
      }
      baselineAttempted = true;
      wasGone = false;
      rootUnreadable = false;
      const skipDirs = incomingUnreadable.map((dir) => dir.path);
      const insideSkipped = (path: string) => skipDirs.some((dir) => isInside(dir, path));
      const holdPrior = (path: string) =>
        Boolean(skippedPaths?.has(path) || settler.waiting(path) || touchedDuringSweep.has(path));
      const nextFiles = new Map<string, string>();
      const nextDirs = new Map<string, number>();
      if (snapshot) {
        for (const [path, sig] of snapshot.files) {
          if (insideSkipped(path) || holdPrior(path)) nextFiles.set(path, sig);
        }
        for (const [dir, mtime] of snapshot.dirs) {
          if (insideSkipped(dir)) nextDirs.set(dir, mtime);
        }
      }
      for (const [path, sig] of incoming.files) {
        if (!insideSkipped(path) && !holdPrior(path)) nextFiles.set(path, sig);
      }
      for (const [dir, mtime] of incoming.dirs) {
        if (!insideSkipped(dir)) nextDirs.set(dir, mtime);
      }
      snapshot = { rootId: incoming.rootId, files: nextFiles, dirs: nextDirs };
      unreadableDirPaths.clear();
      for (const dir of skipDirs) unreadableDirPaths.add(dir);
      if (skipDirs.length > 0) osWatch.clearRetry();
      else osWatch.onCleanSweep(incoming.rootId);
      ensureScheduled();
    };

    const stop = () => {
      closed = true;
      sharedSweepScheduler.remove(sweepTask);
      clearTimeout(startLook);
      osWatch.close();
      settler.close();
    };

    osWatch.arm();
    startLook = setTimeout(() => {
      if (!closed) listener.onChange([root]);
    }, lookMs);
    startLook.unref?.();
    if (!options.deferBaseline) ensureScheduled();

    return {
      close: stop,
      waiting: (path) => settler.waiting(path),
      waitingPaths: () => settler.waitingPaths(),
      checkNow() {
        if (closed) return;
        sharedSweepScheduler.requestCheckNow();
      },
      seedSnapshot,
    };
  };
}
