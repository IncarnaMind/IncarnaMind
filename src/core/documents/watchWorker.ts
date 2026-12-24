/**
 * Off-main-thread `fs.watch` host (#4407).
 * - On macOS, libuv's `uv__fsevents_close` waits synchronously on `fseventsd`, which can stall
 *   the Electron main process for seconds when the OS daemon is busy.
 * - On Linux, Node's JS recursive watcher (`internal/fs/recursive_watch.js`) calls `lstatSync` /
 *   `statSync` / `watch` inside `FSEvent._handle.onchange` without catching `EACCES`/`EPERM`/
 *   `ENOTDIR`, raising an uncaught exception when a watched root or subfolder turns unreadable or
 *   is replaced. Hosting `fs.watch` in this unref'd worker isolates the core process and tears down
 *   only the faulting folder's watcher so sibling folders keep their live watch.
 * - On Windows, libuv asks the disk for the long name of every changed file before it calls back,
 *   on the thread that watches: a busy disk held the Electron main process for seconds (#4184).
 */
import { type FSWatcher, openSync, readSync, realpathSync, watch } from "node:fs";
import { resolve, sep } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

export type WatchWorkerRequest =
  | { kind: "add"; id: number; root: string; recursive: boolean }
  | { kind: "remove"; id: number }
  | { close: true };

export type WatchWorkerMessage =
  | { kind: "armed"; id: number; roots: readonly string[] }
  | { kind: "event"; id: number; filename: string | null }
  | { kind: "error"; id: number; message: string; code?: string };

const port = parentPort;
if (!port) throw new Error("The folder-watch worker must run as a worker thread.");

interface WatchEntry {
  readonly id: number;
  readonly roots: readonly string[];
  readonly watcher: FSWatcher;
}

const watchers = new Map<number, WatchEntry>();

const send = (message: WatchWorkerMessage) => port.postMessage(message);

function errorCodeOf(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" && code.length > 0 ? code : undefined;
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

function rootsOf(root: string): string[] {
  const normalized = resolve(root);
  try {
    const real = realpathSync(normalized);
    return real === normalized ? [normalized] : [normalized, real];
  } catch {
    return [normalized];
  }
}

function sendError(id: number, error: unknown): void {
  const code = errorCodeOf(error);
  send({
    kind: "error",
    id,
    message: error instanceof Error ? error.message : String(error),
    ...(code && { code }),
  });
}

function failEntry(entry: WatchEntry, error: unknown): void {
  if (watchers.get(entry.id) !== entry) return;
  watchers.delete(entry.id);
  try {
    entry.watcher.close();
  } catch {
    // Already closed or invalidated.
  }
  sendError(entry.id, error);
}

// Isolate synchronous throws from Node's Linux recursive_watch event handler to the matching
// folder so sibling Linked folders keep their live watch without restarting the worker.
process.on("uncaughtException", (error) => {
  const faultPath = errorPathOf(error);
  if (faultPath !== null) {
    let matched: WatchEntry | null = null;
    let matchedLen = -1;
    for (const entry of watchers.values()) {
      for (const root of entry.roots) {
        if (matchesRoot(root, faultPath) && root.length > matchedLen) {
          matched = entry;
          matchedLen = root.length;
        }
      }
    }
    if (matched) {
      failEntry(matched, error);
      return;
    }
  }
  for (const entry of [...watchers.values()]) {
    try {
      entry.watcher.close();
    } catch {
      // Ignore close errors while exiting.
    }
  }
  watchers.clear();
  throw error;
});

port.on("message", (request: WatchWorkerRequest) => {
  if ("close" in request) {
    for (const entry of watchers.values()) {
      try {
        entry.watcher.close();
      } catch {
        // Ignore close errors during shutdown.
      }
    }
    watchers.clear();
    port.close();
    const stall: unknown = (workerData as { closeStall?: unknown } | null)?.closeStall;
    if (typeof stall === "string") readSync(openSync(stall, "r"), Buffer.alloc(1));
    return;
  }
  if (request.kind === "remove") {
    const existing = watchers.get(request.id);
    if (!existing) return;
    watchers.delete(request.id);
    try {
      existing.watcher.close();
    } catch {
      // Ignore close errors on already-invalidated handles.
    }
    return;
  }
  try {
    const roots = rootsOf(request.root);
    const watcher = watch(
      request.root,
      { recursive: request.recursive, persistent: false },
      (_event, filename) => {
        if (!watchers.has(request.id)) return;
        send({ kind: "event", id: request.id, filename: filename ? filename.toString() : null });
      },
    );
    const entry: WatchEntry = { id: request.id, roots, watcher };
    watcher.on("error", (error) => failEntry(entry, error));
    watchers.set(request.id, entry);
    send({ kind: "armed", id: request.id, roots });
  } catch (error) {
    sendError(request.id, error);
  }
});
