/**
 * Platform OS folder watcher host (#4407). On macOS, hosts `fs.watch` on one shared unref'd
 * worker thread so `FSWatcher.close()` (`uv__fsevents_close`) never stalls the main process;
 * logs once with the active folder count (no paths) if the worker dies unexpectedly.
 */
import { type FSWatcher, watch } from "node:fs";
import type { Worker } from "node:worker_threads";
import { closeWorkerThread } from "../workerClose";
import type { WatchWorkerMessage, WatchWorkerRequest } from "./watchWorker";
import startWatchWorker from "./watchWorker?nodeWorker";

interface WorkerSubscription {
  onEvent(filename: string | null): void;
  onError(error: unknown): void;
}

let sharedWorker: Worker | null = null;
let nextWatchId = 1;
const workerSubs = new Map<number, WorkerSubscription>();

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

function retireIdleWatchWorker(): void {
  if (workerSubs.size > 0 || !sharedWorker) return;
  const worker = sharedWorker;
  sharedWorker = null;
  closeWorkerThread(worker);
}

function ensureWatchWorker(): Worker {
  if (sharedWorker) return sharedWorker;
  const worker = startWatchWorker({ name: "incarnamind-watch" });
  worker.on("message", (message: WatchWorkerMessage) => {
    const sub = workerSubs.get(message.id);
    if (!sub) return;
    if (message.kind === "event") {
      sub.onEvent(message.filename);
    } else {
      workerSubs.delete(message.id);
      retireIdleWatchWorker();
      sub.onError(new Error(message.message));
    }
  });
  const handleWorkerEnd = (error: unknown) => {
    if (sharedWorker !== worker) return;
    sharedWorker = null;
    const active = [...workerSubs.values()];
    workerSubs.clear();
    if (active.length > 0) {
      console.warn(formatWatchWorkerExit(error, active.length));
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
