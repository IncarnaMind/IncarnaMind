/**
 * Platform OS folder watcher host (#4407). On macOS and Linux, hosts `fs.watch` on one shared
 * unref'd worker thread: on macOS so `uv__fsevents_close` never stalls the main process; on Linux
 * so synchronous throws from Node's JS `recursive_watch.js` (`lstatSync`/`statSync`/`watch` inside
 * `FSEvent._handle.onchange`) never crash the core process. Windows uses native libuv
 * `ReadDirectoryChangesW` (`watchers.js`), which delivers errors on `watcher.on("error")` without
 * JS `lstatSync` callbacks, so Windows stays in-process.
 */
import { type FSWatcher, watch } from "node:fs";
import { resolve, sep } from "node:path";
import type { Worker } from "node:worker_threads";
import { closeWorkerThread } from "../workerClose";
import type { WatchWorkerMessage, WatchWorkerRequest } from "./watchWorker";
import startWatchWorker from "./watchWorker?nodeWorker";

interface WorkerSubscription {
  readonly id: number;
  readonly root: string;
  roots: readonly string[];
  readonly recursive: boolean;
  onEvent(filename: string | null): void;
  onError(error: unknown): void;
  onDropped?: (delayMs?: number) => void;
  onPosted?: () => void;
}

const USE_WATCH_WORKER = process.platform === "darwin" || process.platform === "linux";
const MAX_RESPAWNS_IN_WINDOW = 3;
const RESPAWN_WINDOW_MS = 10_000;

let sharedWorker: Worker | null = null;
let nextWatchId = 1;
const workerSubs = new Map<number, WorkerSubscription>();
let recentRespawns: number[] = [];
let workerStartedAt: number | null = null;
let workerStartRecorded = false;
let respawnTimer: ReturnType<typeof setTimeout> | undefined;
/** Each watch worker asked to close, until it has exited. */
const closingWorkers = new Set<Promise<void>>();
/** A named pipe each watch worker reads after closing, in tests: a close stuck in the OS. */
let closeStall: string | null = null;

/**
 * Test-only: each watch worker started from now on, once closed, blocks reading the named pipe at
 * `path` until something is written to it, as a close waiting on `fseventsd` does (#4407). Null
 * stops it for the workers started after.
 */
export function stallWatchWorkerClose(path: string | null): void {
  closeStall = path;
}

/**
 * The watch workers asked to close that are still running, ended when every one has exited; null
 * when none is. On macOS a worker's close can wait on `fseventsd` for as long as it is busy, and the
 * process can't exit before it (#4407).
 */
export function watchWorkersClosing(): Promise<void> | null {
  return closingWorkers.size > 0 ? Promise.all(closingWorkers).then(() => undefined) : null;
}

export function formatWatchWorkerExit(error: unknown, watchedCount: number): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const tag =
    typeof code === "string" && code.length > 0
      ? code
      : error instanceof Error && /^exit:\d+$/.test(error.message)
        ? error.message
        : error instanceof Error
          ? error.name
          : "error";
  return `Folder-watch worker exited (${tag}) with ${watchedCount} watched folder(s); recreating on next watch.`;
}

function errorPathOf(error: unknown): string | null {
  const raw = (error as { path?: unknown } | undefined)?.path;
  if (typeof raw === "string" && raw.length > 0) return resolve(raw);
  if (Buffer.isBuffer(raw) && raw.length > 0) return resolve(raw.toString("utf8"));
  return null;
}

function matchesRoot(root: string, path: string): boolean {
  if (path === root) return true;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return path.startsWith(prefix);
}

function clearRespawnTimer(): void {
  if (!respawnTimer) return;
  clearTimeout(respawnTimer);
  respawnTimer = undefined;
}

function retireIdleWatchWorker(): void {
  if (workerSubs.size > 0) return;
  clearRespawnTimer();
  if (!sharedWorker) return;
  const worker = sharedWorker;
  sharedWorker = null;
  workerStartedAt = null;
  workerStartRecorded = false;
  const exited = new Promise<void>((done) => worker.once("exit", () => done()));
  closingWorkers.add(exited);
  void exited.then(() => closingWorkers.delete(exited));
  closeWorkerThread(worker);
}

function pruneRespawns(now: number): void {
  const cutoff = now - RESPAWN_WINDOW_MS;
  recentRespawns = recentRespawns.filter((at) => at >= cutoff);
}

function respawnWaitMs(now = Date.now()): number {
  pruneRespawns(now);
  if (recentRespawns.length < MAX_RESPAWNS_IN_WINDOW) return 0;
  const oldest = recentRespawns[0] ?? now;
  return Math.max(1, oldest + RESPAWN_WINDOW_MS + 1 - now);
}

function failAllSubs(error: unknown): void {
  const pending = [...workerSubs.values()];
  workerSubs.clear();
  retireIdleWatchWorker();
  queueMicrotask(() => {
    for (const sub of pending) sub.onError(error);
  });
}

function scheduleDeferredWorkerStart(delayMs: number): void {
  if (respawnTimer || sharedWorker || workerSubs.size === 0) return;
  respawnTimer = setTimeout(() => {
    respawnTimer = undefined;
    if (workerSubs.size === 0 || sharedWorker) return;
    const wait = respawnWaitMs();
    if (wait > 0) {
      scheduleDeferredWorkerStart(wait);
      return;
    }
    try {
      flushWorkerSubs(true);
    } catch (error) {
      failAllSubs(error);
    }
  }, delayMs);
  respawnTimer.unref?.();
}

function flushWorkerSubs(recordRestart: boolean): void {
  if (workerSubs.size === 0 || sharedWorker) return;
  const worker = startSharedWorker(recordRestart);
  for (const sub of workerSubs.values()) {
    const message: WatchWorkerRequest = {
      kind: "add",
      id: sub.id,
      root: sub.root,
      recursive: sub.recursive,
    };
    worker.postMessage(message);
    sub.onPosted?.();
  }
}

function startSharedWorker(recordRestart: boolean): Worker {
  if (sharedWorker) return sharedWorker;
  clearRespawnTimer();
  const now = Date.now();
  pruneRespawns(now);
  if (recordRestart) {
    recentRespawns.push(now);
    workerStartRecorded = true;
  } else {
    workerStartRecorded = false;
  }
  workerStartedAt = now;
  const worker = startWatchWorker({
    name: "incarnamind-watch",
    ...(closeStall && { workerData: { closeStall } }),
  });
  worker.on("message", (message: WatchWorkerMessage) => {
    const sub = workerSubs.get(message.id);
    if (!sub) return;
    if (message.kind === "armed") {
      sub.roots = message.roots;
      return;
    }
    if (message.kind === "event") {
      sub.onEvent(message.filename);
    } else {
      workerSubs.delete(message.id);
      retireIdleWatchWorker();
      const err = new Error(message.message) as NodeJS.ErrnoException;
      if (message.code) err.code = message.code;
      sub.onError(err);
    }
  });
  const handleWorkerEnd = (error: unknown) => {
    if (sharedWorker !== worker) return;
    sharedWorker = null;
    if (!workerStartRecorded && workerStartedAt !== null) {
      recentRespawns.push(workerStartedAt);
      workerStartRecorded = true;
    }
    workerStartedAt = null;
    const active = [...workerSubs.values()];
    if (active.length === 0) return;
    console.warn(formatWatchWorkerExit(error, active.length));
    // The real worker's watch faults lack a path; named paths come from host-side errors.
    const faultPath = errorPathOf(error);
    const culprits =
      faultPath !== null
        ? active.filter((sub) => sub.roots.some((root) => matchesRoot(root, faultPath)))
        : [];
    const survivors = culprits.length > 0 ? active.filter((sub) => !culprits.includes(sub)) : [];
    if (survivors.length > 0) {
      const wait = respawnWaitMs();
      if (wait === 0) {
        for (const sub of culprits) workerSubs.delete(sub.id);
        try {
          const fresh = startSharedWorker(true);
          for (const sub of survivors) {
            const add: WatchWorkerRequest = {
              kind: "add",
              id: sub.id,
              root: sub.root,
              recursive: sub.recursive,
            };
            fresh.postMessage(add);
          }
          for (const sub of culprits) sub.onError(error);
          for (const sub of survivors) sub.onEvent(null);
          return;
        } catch {
          // Fall through to notifying every subscription.
        }
      } else {
        workerSubs.clear();
        for (const sub of culprits) sub.onError(error);
        for (const sub of survivors) {
          if (sub.onDropped) sub.onDropped(wait);
          else sub.onError(error);
        }
        return;
      }
    }
    workerSubs.clear();
    for (const sub of active) sub.onError(error);
  };
  worker.on("error", handleWorkerEnd);
  worker.on("exit", (code) => {
    if (sharedWorker !== worker) return;
    if (workerSubs.size > 0) handleWorkerEnd(new Error(`exit:${code}`));
    else {
      sharedWorker = null;
      workerStartedAt = null;
      workerStartRecorded = false;
    }
  });
  // Unref only after every listener is registered: adding a "message" listener re-refs the port.
  worker.unref();
  sharedWorker = worker;
  return worker;
}

export function openOsWatch(
  root: string,
  recursive: boolean,
  onEvent: (filename: string | null) => void,
  onError: (error: unknown) => void,
  onDropped?: (delayMs?: number) => void,
  onDeferred?: (waiting: boolean) => void,
): () => void {
  if (USE_WATCH_WORKER) {
    const id = nextWatchId++;
    workerSubs.set(id, {
      id,
      root,
      roots: [resolve(root)],
      recursive,
      onEvent,
      onError,
      ...(onDropped && { onDropped }),
      ...(onDeferred && { onPosted: () => onDeferred(false) }),
    });
    try {
      if (sharedWorker) {
        const message: WatchWorkerRequest = { kind: "add", id, root, recursive };
        sharedWorker.postMessage(message);
      } else {
        const wait = respawnWaitMs();
        if (wait > 0) {
          onDeferred?.(true);
          scheduleDeferredWorkerStart(wait);
        } else flushWorkerSubs(recentRespawns.length > 0);
      }
    } catch (error) {
      failAllSubs(error);
    }
    return () => {
      if (!workerSubs.delete(id)) return;
      if (workerSubs.size === 0) {
        retireIdleWatchWorker();
        return;
      }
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
