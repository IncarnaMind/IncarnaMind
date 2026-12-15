/**
 * Off-main-thread `fs.watch` host used on macOS (#4407). libuv's `uv__fsevents_close` waits
 * synchronously on `fseventsd`, which can stall the Electron main process for seconds when the OS
 * daemon is busy; running `fs.watch` on one unref'd worker thread keeps `close()` non-blocking.
 */
import { type FSWatcher, watch } from "node:fs";
import { parentPort } from "node:worker_threads";

export type WatchWorkerRequest =
  | { kind: "add"; id: number; root: string; recursive: boolean }
  | { kind: "remove"; id: number }
  | { close: true };

export type WatchWorkerMessage =
  | { kind: "event"; id: number; filename: string | null }
  | { kind: "error"; id: number; message: string };

const port = parentPort;
if (!port) throw new Error("The folder-watch worker must run as a worker thread.");

const watchers = new Map<number, FSWatcher>();

const send = (message: WatchWorkerMessage) => port.postMessage(message);

port.on("message", (request: WatchWorkerRequest) => {
  if ("close" in request) {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    port.close();
    return;
  }
  if (request.kind === "remove") {
    const existing = watchers.get(request.id);
    if (!existing) return;
    watchers.delete(request.id);
    existing.close();
    return;
  }
  try {
    const watcher = watch(
      request.root,
      { recursive: request.recursive, persistent: false },
      (_event, filename) => {
        if (!watchers.has(request.id)) return;
        send({ kind: "event", id: request.id, filename: filename ? filename.toString() : null });
      },
    );
    watcher.on("error", (error) => {
      if (watchers.get(request.id) !== watcher) return;
      watchers.delete(request.id);
      watcher.close();
      send({
        kind: "error",
        id: request.id,
        message: error instanceof Error ? error.message : String(error),
      });
    });
    watchers.set(request.id, watcher);
  } catch (error) {
    send({
      kind: "error",
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});
