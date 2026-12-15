/**
 * Watching a Linked folder while the app runs, with `fs.watch` in recursive
 * mode: Node 24 supports it on macOS (FSEvents), Windows
 * (ReadDirectoryChangesW) and Linux (inotify on each folder, set up by Node),
 * so no dependency is needed. A folder holding files added on their own is
 * watched without what is below it.
 *
 * On macOS, `fseventsd` can stall event delivery for 10–30+ seconds under heavy disk load and
 * `FSWatcher.close()` (`uv__fsevents_close`) synchronously blocks the thread while waiting on the
 * daemon (#4407). We therefore host macOS `fs.watch` on one unref'd worker thread so closing never
 * stalls the main process, and pair `fs.watch` with a self-throttling metadata sweep (plus
 * explicit `checkNow()` on window focus) so delayed or dropped OS events are still caught.
 *
 * Events come in bursts (an editor saving, a download being written), and
 * name a path without saying what happened to it. Each path is reported once
 * it has settled: no event for `settleMs`, and its size and modified time the
 * same at two checks `settleMs` apart, so a file still being written is read
 * once it is complete. What changed is for the caller to work out.
 */
import { type FSWatcher, watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { diffTreeSnapshots, nextSweepDelayMs, scanTreeSnapshot } from "./watchSweep";
import type { WatchWorkerMessage, WatchWorkerRequest } from "./watchWorker";
import startWatchWorker from "./watchWorker?nodeWorker";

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
  /** Checks the folder now for changes the OS watcher may have delayed or missed (#4407). */
  checkNow?(): void;
}

export interface WatchOptions {
  /** Whether what is in its folders, at any depth, is watched too. Defaults to true. */
  recursive?: boolean;
  /** Relative POSIX paths to skip during periodic metadata sweeps (ignored folders, data dir). */
  shouldSkip?: (relativePath: string) => boolean;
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
const MAX_SWEEP_MS = 60_000;

interface WorkerSubscription {
  onEvent(filename: string | null): void;
  onError(error: unknown): void;
}

let sharedWorker: Worker | null = null;
let nextWatchId = 1;
const workerSubs = new Map<number, WorkerSubscription>();

function ensureWatchWorker(): Worker {
  if (sharedWorker) return sharedWorker;
  const worker = startWatchWorker({});
  worker.unref();
  worker.on("message", (message: WatchWorkerMessage) => {
    const sub = workerSubs.get(message.id);
    if (!sub) return;
    if (message.kind === "event") {
      sub.onEvent(message.filename);
    } else {
      workerSubs.delete(message.id);
      sub.onError(new Error(message.message));
    }
  });
  const handleWorkerEnd = (error: unknown) => {
    if (sharedWorker !== worker) return;
    sharedWorker = null;
    const active = [...workerSubs.values()];
    workerSubs.clear();
    for (const sub of active) sub.onError(error);
  };
  worker.on("error", handleWorkerEnd);
  worker.on("exit", (code) => {
    if (workerSubs.size > 0) handleWorkerEnd(new Error(`Folder-watch worker exited (${code}).`));
    else if (sharedWorker === worker) sharedWorker = null;
  });
  sharedWorker = worker;
  return worker;
}

function openOsWatch(
  root: string,
  recursive: boolean,
  onEvent: (filename: string | null) => void,
  onError: (error: unknown) => void,
): () => void {
  if (process.platform === "darwin") {
    const id = nextWatchId++;
    workerSubs.set(id, { onEvent, onError });
    try {
      const worker = ensureWatchWorker();
      const message: WatchWorkerRequest = { kind: "add", id, root, recursive };
      worker.postMessage(message);
    } catch (error) {
      workerSubs.delete(id);
      queueMicrotask(() => onError(error));
    }
    return () => {
      if (!workerSubs.delete(id)) return;
      const remove: WatchWorkerRequest = { kind: "remove", id };
      try {
        sharedWorker?.postMessage(remove);
      } catch {
        // Worker already gone.
      }
    };
  }
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(root, { recursive, persistent: false }, (_event, filename) => {
      onEvent(filename ? filename.toString() : null);
    });
    watcher.on("error", onError);
  } catch (error) {
    queueMicrotask(() => onError(error));
  }
  return () => {
    watcher?.close();
  };
}

/**
 * Watches with `fs.watch`, reporting each path once it has settled for `settleMs`, the whole
 * folder once `lookMs` after it started, and catching delayed or dropped events via a
 * self-throttling metadata sweep.
 */
export function fsWatchFolder(settleMs: number, lookMs = START_LOOK_MS): WatchFolder {
  const minSweepMs = Math.max(150, settleMs * 4);
  const idleSweepMs = Math.max(300, settleMs * 10);
  return (root, listener, options = {}) => {
    interface Pending {
      timer?: ReturnType<typeof setTimeout>;
      signature?: string;
    }
    const pending = new Map<string, Pending>();
    let closed = false;
    let closeOsWatch: (() => void) | undefined;
    let startLook: ReturnType<typeof setTimeout> | undefined;
    let sweepTimer: ReturnType<typeof setTimeout> | undefined;
    let snapshot: Map<string, string> | null = null;
    let wasGone = false;
    let sweeping = false;
    let recheckWanted = false;
    let idleStreak = 0;
    const touchedDuringSweep = new Set<string>();
    const recursive = options.recursive ?? true;

    const stop = () => {
      closed = true;
      clearTimeout(startLook);
      clearTimeout(sweepTimer);
      closeOsWatch?.();
      closeOsWatch = undefined;
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
    };

    const fail = (error: unknown) => {
      if (closed) return;
      stop();
      listener.onError(error);
    };

    const schedule = (path: string, entry: Pending) => {
      entry.timer = setTimeout(() => void settle(path, entry), settleMs);
      entry.timer.unref?.();
    };

    const touched = (path: string, initialSignature?: string) => {
      if (closed) return;
      idleStreak = 0;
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
        // Still changing, or not checked yet: look again once more time has passed.
        entry.signature = signature;
        schedule(path, entry);
        return;
      }
      pending.delete(path);
      if (sweeping) touchedDuringSweep.add(path);
      if (snapshot) {
        if (signature === "gone") snapshot.delete(path);
        else if (signature.startsWith("f:")) snapshot.set(path, signature);
      }
      listener.onChange([path]);
    };

    const scheduleSweep = (delayMs: number) => {
      if (closed) return;
      clearTimeout(sweepTimer);
      sweepTimer = setTimeout(() => {
        sweepTimer = undefined;
        void runSweep();
      }, delayMs);
      sweepTimer.unref?.();
    };

    const runSweep = async () => {
      if (closed) return;
      if (sweeping) {
        recheckWanted = true;
        return;
      }
      sweeping = true;
      recheckWanted = false;
      touchedDuringSweep.clear();
      const started = performance.now();
      const scanned = await scanTreeSnapshot(root, {
        recursive,
        shouldSkip: options.shouldSkip,
        isCancelled: () => closed,
      });
      const elapsedMs = performance.now() - started;
      sweeping = false;
      if (closed || scanned === "cancelled") return;
      if (scanned === "gone") {
        const hadSnapshot = snapshot !== null;
        snapshot = null;
        wasGone = true;
        if (hadSnapshot) listener.onChange([root]);
        idleStreak += 1;
      } else if (snapshot === null) {
        snapshot = scanned;
        if (wasGone) {
          wasGone = false;
          listener.onChange([root]);
        }
        if (touchedDuringSweep.size > 0) recheckWanted = true;
      } else {
        const changed = diffTreeSnapshots(snapshot, scanned);
        for (const [path, signature] of scanned) {
          if (!touchedDuringSweep.has(path) && !pending.has(path)) snapshot.set(path, signature);
        }
        for (const path of [...snapshot.keys()]) {
          if (!scanned.has(path) && !touchedDuringSweep.has(path) && !pending.has(path)) {
            snapshot.delete(path);
          }
        }
        const toTouch = changed.filter(
          (path) => !touchedDuringSweep.has(path) && !pending.has(path),
        );
        for (const path of toTouch) touched(path, scanned.get(path) ?? "gone");
        if (toTouch.length > 0) idleStreak = 0;
        else idleStreak += 1;
      }
      if (recheckWanted) {
        recheckWanted = false;
        scheduleSweep(settleMs);
        return;
      }
      scheduleSweep(
        nextSweepDelayMs(elapsedMs, {
          minMs: minSweepMs,
          idleMs: idleSweepMs,
          maxMs: MAX_SWEEP_MS,
          idleStreak,
        }),
      );
    };

    closeOsWatch = openOsWatch(
      root,
      recursive,
      (filename) => {
        if (closed) return;
        // No name: something changed, but not said where. Look at the whole folder.
        touched(filename ? join(root, filename) : root);
      },
      fail,
    );
    startLook = setTimeout(() => {
      if (!closed) listener.onChange([root]);
    }, lookMs);
    startLook.unref?.();
    // Establish the baseline snapshot asynchronously after the watch starts.
    scheduleSweep(0);

    return {
      close: stop,
      checkNow() {
        if (closed) return;
        idleStreak = 0;
        if (sweeping) {
          recheckWanted = true;
          return;
        }
        clearTimeout(sweepTimer);
        sweepTimer = undefined;
        void runSweep();
      },
    };
  };
}
