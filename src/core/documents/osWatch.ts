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
  armed: boolean;
  onEvent(filename: string | null): void;
  onError(error: unknown): void;
  onDropped?: () => void;
}

const USE_WATCH_WORKER = process.platform === "darwin" || process.platform === "linux";
const MAX_RESPAWNS_IN_WINDOW = 3;
const RESPAWN_WINDOW_MS = 10_000;

let sharedWorker: Worker | null = null;
let nextWatchId = 1;
const workerSubs = new Map<number, WorkerSubscription>();
let recentRespawns: number[] = [];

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

function retireIdleWatchWorker(): void {
  if (workerSubs.size > 0 || !sharedWorker) return;
  const worker = sharedWorker;
  sharedWorker = null;
  closeWorkerThread(worker);
}

function canRespawnWorker(): boolean {
  const cutoff = Date.now() - RESPAWN_WINDOW_MS;
  recentRespawns = recentRespawns.filter((at) => at >= cutoff);
  if (recentRespawns.length >= MAX_RESPAWNS_IN_WINDOW) return false;
  recentRespawns.push(Date.now());
  return true;
}

function ensureWatchWorker(): Worker {
  if (sharedWorker) return sharedWorker;
  const worker = startWatchWorker({ name: "incarnamind-watch" });
  worker.on("message", (message: WatchWorkerMessage) => {
    const sub = workerSubs.get(message.id);
    if (!sub) return;
    if (message.kind === "armed") {
      sub.armed = true;
      sub.roots = message.roots;
      return;
    }
    if (message.kind === "event") {
      sub.armed = true;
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
    const active = [...workerSubs.values()];
    if (active.length === 0) return;
    console.warn(formatWatchWorkerExit(error, active.length));
    const faultPath = errorPathOf(error);
    const matchedByPath =
      faultPath !== null
        ? active.filter((sub) => sub.roots.some((root) => matchesRoot(root, faultPath)))
        : [];
    const culprits =
      matchedByPath.length > 0
        ? matchedByPath
        : active.some((sub) => sub.armed)
          ? active.filter((sub) => !sub.armed)
          : [];
    const survivors = culprits.length > 0 ? active.filter((sub) => !culprits.includes(sub)) : [];
    if (survivors.length > 0 && canRespawnWorker()) {
      for (const sub of culprits) workerSubs.delete(sub.id);
      try {
        const fresh = ensureWatchWorker();
        for (const sub of survivors) {
          sub.armed = false;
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
    }
    workerSubs.clear();
    if (culprits.length > 0 && survivors.length > 0) {
      for (const sub of culprits) sub.onError(error);
      for (const sub of survivors) {
        if (sub.onDropped) sub.onDropped();
        else sub.onError(error);
      }
      return;
    }
    for (const sub of active) sub.onError(error);
  };
  worker.on("error", handleWorkerEnd);
  worker.on("exit", (code) => {
    if (sharedWorker !== worker) return;
    if (workerSubs.size > 0) handleWorkerEnd(new Error(`exit:${code}`));
    else sharedWorker = null;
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
  onDropped?: () => void,
): () => void {
  if (USE_WATCH_WORKER) {
    const id = nextWatchId++;
    workerSubs.set(id, {
      id,
      root,
      roots: [resolve(root)],
      recursive,
      armed: false,
      onEvent,
      onError,
      ...(onDropped && { onDropped }),
    });
    try {
      const worker = ensureWatchWorker();
      const message: WatchWorkerRequest = { kind: "add", id, root, recursive };
      worker.postMessage(message);
    } catch (error) {
      workerSubs.delete(id);
      retireIdleWatchWorker();
      queueMicrotask(() => onError(error));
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
