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
 * We host macOS and Linux `fs.watch` on one unref'd worker thread so closing never stalls the main
 * process and per-folder Linux watch faults stay isolated from the core process and sibling
 * folders, and pair `fs.watch` with one shared CPU-budgeted sweep scheduler across all watched
 * folders (plus coalesced `checkNow()` on window focus/activate/wake).
 *
 * Events come in bursts (an editor saving, a download being written), and
 * name a path without saying what happened to it. Each path is reported once
 * it has settled: no event for `settleMs`, and its size and modified time the
 * same at two checks `settleMs` apart, so a file still being written is read
 * once it is complete. What changed is for the caller to work out.
 */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { isInside } from "./files";
import { createResilientOsWatch } from "./osWatchRetry";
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
}

/** Starts watching a folder, at any depth unless `recursive` is false. */
export type WatchFolder = (
  root: string,
  listener: WatchListener,
  options?: WatchOptions,
) => FolderWatcher;

/** A path's size, modified time and type, or "gone": what must stay the same for it to have settled. */
async function signatureOf(path: string): Promise<string> {
  try {
    const info = await lstat(path);
    return `${info.isDirectory() ? "d" : "f"}:${info.size}:${info.mtimeMs}`;
  } catch {
    return "gone";
  }
}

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
export function fsWatchFolder(settleMs: number, lookMs = START_LOOK_MS): WatchFolder {
  const minSweepMs = Math.max(150, settleMs * 4);
  return (root, listener, options = {}) => {
    interface Pending {
      timer?: ReturnType<typeof setTimeout>;
      signature?: string;
    }
    const pending = new Map<string, Pending>();
    let closed = false;
    let startLook: ReturnType<typeof setTimeout> | undefined;
    let snapshot: TreeSnapshot | null = null;
    let baselineAttempted = false;
    let wasGone = false;
    let rootUnreadable = false;
    let sweeping = false;
    let sawActivity = false;
    const touchedDuringSweep = new Set<string>();
    const unreadableDirPaths = new Set<string>();
    const recursive = options.recursive ?? true;

    const schedule = (path: string, entry: Pending) => {
      entry.timer = setTimeout(() => void settle(path, entry), settleMs);
      entry.timer.unref?.();
    };

    const touched = (path: string, initialSignature?: string) => {
      if (closed) return;
      sawActivity = true;
      sharedSweepScheduler.notifyActivity();
      if (sweeping) touchedDuringSweep.add(path);
      const entry = pending.get(path);
      if (entry) {
        clearTimeout(entry.timer);
        entry.signature = undefined;
        schedule(path, entry);
      } else {
        const created: Pending =
          initialSignature !== undefined ? { signature: initialSignature } : {};
        pending.set(path, created);
        schedule(path, created);
      }
    };

    const settle = async (path: string, entry: Pending) => {
      const signature = await signatureOf(path);
      if (closed || pending.get(path) !== entry) return;
      if (entry.signature !== signature) {
        entry.signature = signature;
        schedule(path, entry);
        return;
      }
      pending.delete(path);
      if (sweeping) touchedDuringSweep.add(path);
      if (snapshot) {
        if (signature === "gone") snapshot.files.delete(path);
        else if (signature.startsWith("f:")) snapshot.files.set(path, signature);
      }
      listener.onChange([path]);
    };

    const reportUnreadable = (dirs: readonly UnreadableDir[]) => {
      for (const dir of dirs) options.onUnreadable?.(dir.code);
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
        rootUnreadable = true;
        options.onUnreadable?.(code);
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
        rootUnreadable = true;
        osWatch.clearRetry();
        options.onUnreadable?.(scanned.code);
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
        if (!touchedDuringSweep.has(path) && !pending.has(path)) {
          snapshot.files.set(path, signature);
        }
      }
      for (const path of [...snapshot.files.keys()]) {
        if (
          !scanned.snapshot.files.has(path) &&
          !insideSkipped(path) &&
          !touchedDuringSweep.has(path) &&
          !pending.has(path)
        ) {
          snapshot.files.delete(path);
        }
      }
      snapshot.rootId = scanned.snapshot.rootId;
      for (const [dir, mtimeMs] of scanned.snapshot.dirs) snapshot.dirs.set(dir, mtimeMs);
      for (const dir of [...snapshot.dirs.keys()]) {
        if (!scanned.snapshot.dirs.has(dir) && !insideSkipped(dir)) snapshot.dirs.delete(dir);
      }
      const toTouch = changed.filter((path) => !touchedDuringSweep.has(path) && !pending.has(path));
      for (const path of toTouch) touched(path, scanned.snapshot.files.get(path) ?? "gone");
      if (recoveredDirs.length > 0) listener.onChange(recoveredDirs);
      return { changed: toTouch.length > 0 || recoveredDirs.length > 0 };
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

    const stop = () => {
      closed = true;
      sharedSweepScheduler.remove(sweepTask);
      clearTimeout(startLook);
      osWatch.close();
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
    };

    osWatch.arm();
    startLook = setTimeout(() => {
      if (!closed) listener.onChange([root]);
    }, lookMs);
    startLook.unref?.();
    sharedSweepScheduler.add(sweepTask);

    return {
      close: stop,
      checkNow() {
        if (closed) return;
        sharedSweepScheduler.requestCheckNow();
      },
    };
  };
}
