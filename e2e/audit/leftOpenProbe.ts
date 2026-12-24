import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CDPSession, ElectronApplication, Page } from "@playwright/test";
import { type Heap, readHeap } from "./leftOpenHeap";

export type Counts = Record<string, number>;

/** Every process below `root` by its own number, name only: arguments may hold keys. */
export function processesBelow(root: number): { pid: number; name: string }[] {
  const all: { pid: number; parent: number; name: string }[] = [];
  if (process.platform === "win32") return [];
  const listed = execFileSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8" });
  for (const line of listed.split("\n")) {
    const parts = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (parts)
      all.push({
        pid: Number(parts[1]),
        parent: Number(parts[2]),
        name: (parts[3] ?? "").split("/").at(-1) ?? "",
      });
  }
  const below: { pid: number; name: string }[] = [];
  const parents = [root];
  while (parents.length > 0) {
    const parent = parents.pop();
    for (const each of all)
      if (each.parent === parent && each.name !== "ps") {
        below.push({ pid: each.pid, name: each.name });
        parents.push(each.pid);
      }
  }
  return below;
}

function openHandles(pid: number): Counts {
  const kinds: Counts = {};
  const add = (kind: string) => {
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    kinds.all = (kinds.all ?? 0) + 1;
  };
  if (process.platform === "linux") {
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      try {
        const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
        const named = /^(\w+):/.exec(target)?.[1];
        add(
          named ??
            (/\.(sqlite|db)/.test(target)
              ? "database"
              : target
                  .replace(/.*\//, "")
                  .replace(/[0-9a-f-]{8,}/g, "#")
                  .slice(0, 40)),
        );
      } catch {
        // Closed since the list was read.
      }
    }
  } else if (process.platform === "darwin") {
    const listed = execFileSync("lsof", ["-n", "-P", "-p", String(pid), "-F", "ft"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of listed.split("\n")) if (line.startsWith("t")) add(line.slice(1));
  }
  return kinds;
}

/** Files and bytes under each entry of a folder. */
export function folderSizes(root: string): Record<string, { files: number; bytes: number }> {
  const sizes: Record<string, { files: number; bytes: number }> = {};
  const walk = (dir: string, into: { files: number; bytes: number }) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, into);
      else if (entry.isFile()) {
        try {
          into.bytes += statSync(path).size;
          into.files++;
        } catch {
          // Removed since the list was read.
        }
      }
    }
  };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const into = { files: 0, bytes: 0 };
    const path = join(root, entry.name);
    try {
      if (entry.isDirectory()) walk(path, into);
      else if (entry.isFile()) {
        into.files = 1;
        into.bytes = statSync(path).size;
      } else continue;
    } catch {
      continue;
    }
    sizes[entry.name] = into;
  }
  return sizes;
}

export const temporaryEntries = () =>
  readdirSync(tmpdir()).filter((name) => /incarnamind|claude|electron/i.test(name)).length;

export interface Reading {
  main: Counts;
  mainKinds: Counts;
  mainListeners: Counts;
  handles: Counts;
  threads: number;
  children: Counts;
  windows: Record<string, Counts>;
  processMb: Counts;
  data: Record<string, { files: number; bytes: number }>;
  home: Record<string, { files: number; bytes: number }>;
  temporary: number;
}

export async function readMain(app: ElectronApplication) {
  return app.evaluate(async (electron) => {
    const v8 = process.getBuiltinModule("node:v8");
    const { EventEmitter } = process.getBuiltinModule("node:events");
    const vm = process.getBuiltinModule("node:vm");
    v8.setFlagsFromString("--expose-gc");
    const collect = vm.runInNewContext("gc") as () => void;
    for (let round = 0; round < 3; round++) {
      collect();
      await new Promise((done) => setTimeout(done, 150));
    }
    const use = process.memoryUsage();
    const mb = (bytes: number) => Math.round((bytes / 1_048_576) * 10) / 10;
    const kinds: Record<string, number> = {};
    for (const kind of process.getActiveResourcesInfo()) kinds[kind] = (kinds[kind] ?? 0) + 1;
    const timer = setTimeout(() => undefined, 0);
    clearTimeout(timer);
    const live = v8 as unknown as {
      queryObjects?: (of: unknown, options: { format: "count" }) => number;
    };
    const countOf = (of: unknown) => {
      try {
        return live.queryObjects?.(of, { format: "count" }) ?? -1;
      } catch {
        return -1;
      }
    };
    kinds["live Timeout"] = countOf(timer.constructor);
    kinds["live EventEmitter"] = countOf(EventEmitter);
    kinds["live AbortSignal"] = countOf(AbortSignal);
    kinds["live Promise"] = countOf(Promise);
    const listeners: Record<string, number> = {};
    const listen = (name: string, emitter: NodeJS.EventEmitter) => {
      for (const event of emitter.eventNames())
        listeners[`${name} ${String(event)}`] = emitter.listenerCount(event);
    };
    listen("process", process);
    listen("app", electron.app);
    listen("ipcMain", electron.ipcMain);
    listen("powerMonitor", electron.powerMonitor);
    listen("nativeTheme", electron.nativeTheme);
    listen("session", electron.session.defaultSession);
    for (const window of electron.BrowserWindow.getAllWindows()) {
      const id =
        /[?&]window=([^&]+)/.exec(window.webContents.getURL())?.[1] === "main" ? "main" : "other";
      if (id !== "main") continue;
      listen("window", window);
      listen("webContents", window.webContents);
    }
    const memory: Record<string, number> = {};
    for (const each of electron.app.getAppMetrics()) {
      const key = each.name || each.serviceName || each.type;
      memory[key] = Math.round(((memory[key] ?? 0) + each.memory.workingSetSize / 1024) * 10) / 10;
    }
    return {
      pid: process.pid,
      main: {
        rss: mb(use.rss),
        heap: mb(use.heapUsed),
        external: mb(use.external),
        arrayBuffers: mb(use.arrayBuffers),
      },
      kinds,
      listeners,
      memory,
      windows: electron.BrowserWindow.getAllWindows().length,
      contents: electron.webContents.getAllWebContents().length,
    };
  });
}

const sessions = new WeakMap<Page, CDPSession>();
export async function sessionOf(app: ElectronApplication, page: Page): Promise<CDPSession> {
  const had = sessions.get(page);
  if (had) return had;
  const session = await app.context().newCDPSession(page);
  await session.send("Performance.enable");
  sessions.set(page, session);
  return session;
}

const LIVE = [
  "ResizeObserver",
  "MutationObserver",
  "IntersectionObserver",
  "AbortController",
  "MessagePort",
  "Worker",
  "Animation",
] as const;

export async function readWindow(app: ElectronApplication, page: Page): Promise<Counts> {
  const cdp = await sessionOf(app, page);
  for (let round = 0; round < 3; round++) {
    await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(150);
  }
  const { metrics } = await cdp.send("Performance.getMetrics");
  const value = (name: string) => metrics.find((each) => each.name === name)?.value ?? 0;
  const counts: Counts = {
    heapMb: Math.round((value("JSHeapUsedSize") / 1_048_576) * 10) / 10,
    nodes: value("Nodes"),
    listeners: value("JSEventListeners"),
    documents: value("Documents"),
    layoutObjects: value("LayoutObjects"),
  };
  counts.inPage = await page.evaluate(() => document.querySelectorAll("*").length);
  counts.intervals = await page.evaluate(
    () => (globalThis as { leftOpenIntervals?: Map<unknown, string> }).leftOpenIntervals?.size ?? 0,
  );
  for (const on of ["window", "document", "document.body"]) {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: on,
      objectGroup: "leftOpen",
    });
    if (!result.objectId) continue;
    const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
      objectId: result.objectId,
    });
    counts[`on ${on}`] = listeners.length;
  }
  for (const kind of LIVE) {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: `${kind}.prototype`,
      objectGroup: "leftOpen",
    });
    if (!result.objectId) continue;
    const { objects } = await cdp.send("Runtime.queryObjects", {
      prototypeObjectId: result.objectId,
      objectGroup: "leftOpen",
    });
    const { result: length } = await cdp.send("Runtime.callFunctionOn", {
      objectId: objects.objectId as string,
      functionDeclaration: "function () { return this.length; }",
      returnByValue: true,
    });
    counts[kind] = Number(length.value ?? 0);
  }
  await cdp.send("Runtime.releaseObjectGroup", { objectGroup: "leftOpen" });
  return counts;
}

/** Intervals started from here on, for `readWindow`. */
export const watchIntervals = (page: Page) =>
  page.evaluate(() => {
    const kept = globalThis as { leftOpenIntervals?: Map<unknown, string> };
    if (kept.leftOpenIntervals) return;
    const running = new Map<unknown, string>();
    kept.leftOpenIntervals = running;
    const start = globalThis.setInterval;
    const stop = globalThis.clearInterval;
    globalThis.setInterval = ((...given: Parameters<typeof start>) => {
      const id = start(...given);
      running.set(id, new Error().stack?.split("\n")[2]?.trim() ?? "");
      return id;
    }) as typeof start;
    globalThis.clearInterval = ((id: Parameters<typeof stop>[0]) => {
      running.delete(id);
      stop(id);
    }) as typeof stop;
  });

export async function read(
  app: ElectronApplication,
  window: Page,
  folders: { data: string; home: string },
): Promise<Reading> {
  const windows: Reading["windows"] = {};
  for (const page of app.windows()) {
    if (page.isClosed()) continue;
    const url = page.url();
    const name = page === window ? "main" : (/([\w-]+)\.html/.exec(url)?.[1] ?? "other");
    windows[name === "index" ? `second ${Object.keys(windows).length}` : name] = await readWindow(
      app,
      page,
    );
  }
  const main = await readMain(app);
  const children: Counts = { all: 0 };
  for (const each of processesBelow(main.pid)) {
    children[each.name] = (children[each.name] ?? 0) + 1;
    children.all = (children.all ?? 0) + 1;
  }
  return {
    main: { ...main.main, windows: main.windows, contents: main.contents },
    mainKinds: main.kinds,
    mainListeners: main.listeners,
    handles: openHandles(main.pid),
    threads:
      process.platform === "linux"
        ? Number(
            /^Threads:\s+(\d+)/m.exec(readFileSync(`/proc/${main.pid}/status`, "utf8"))?.[1] ?? 0,
          )
        : 0,
    children,
    windows,
    processMb: main.memory,
    data: folderSizes(folders.data),
    home: folderSizes(folders.home),
    temporary: temporaryEntries(),
  };
}

let taken = 0;
export async function mainHeap(app: ElectronApplication, folder: string): Promise<Heap> {
  const path = join(folder, `main-${++taken}.heapsnapshot`);
  await app.evaluate(async (_electron, to) => {
    process.getBuiltinModule("node:v8").writeHeapSnapshot(to);
  }, path);
  return readHeap(path);
}

export async function windowHeap(
  app: ElectronApplication,
  page: Page,
  folder: string,
): Promise<Heap> {
  const { closeSync, openSync, writeSync } = process.getBuiltinModule("node:fs");
  const path = join(folder, `window-${++taken}.heapsnapshot`);
  const cdp = await sessionOf(app, page);
  const file = openSync(path, "w");
  const keep = ({ chunk }: { chunk: string }) => void writeSync(file, chunk);
  cdp.on("HeapProfiler.addHeapSnapshotChunk", keep);
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  cdp.off("HeapProfiler.addHeapSnapshotChunk", keep);
  closeSync(file);
  return readHeap(path);
}

/** Rows in each table and its bytes, read beside the running app. */
export function tables(dataDir: string): Record<string, number> {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const file = readdirSync(dataDir).find((name) => /\.(sqlite3?|db)$/.test(name));
  if (!file) return {};
  // The app holds its database locked: a copy is read, its write-ahead log with it.
  const copy = mkdtempSync(join(tmpdir(), "left-open-db-"));
  for (const suffix of ["", "-wal"])
    if (existsSync(join(dataDir, file + suffix)))
      copyFileSync(join(dataDir, file + suffix), join(copy, file + suffix));
  const db = new DatabaseSync(join(copy, file));
  try {
    const rows: Record<string, number> = {};
    for (const { name } of db
      .prepare("select name from sqlite_master where type = 'table' and sql not like '%virtual%'")
      .all() as { name: string }[]) {
      try {
        rows[name] = Number(
          (db.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n,
        );
      } catch {
        // A table of an extension this Node doesn't have.
      }
    }
    return rows;
  } finally {
    db.close();
    rmSync(copy, { recursive: true, force: true });
  }
}

/** Writes down where each timer of the main process was set, until it has run or is cleared. */
export const openTimerBook = (app: ElectronApplication) =>
  app.evaluate(() => {
    const open = new Map<unknown, string>();
    (globalThis as { leftOpenTimers?: Map<unknown, string> }).leftOpenTimers = open;
    const place = () =>
      (new Error().stack ?? "")
        .split("\n")
        .slice(3, 9)
        .filter((line) => !line.includes("node:internal"))
        .slice(0, 4)
        .map((line) =>
          line
            .trim()
            .replace(/^at /, "")
            .replace(/\(?[^\s(]*[/\\]out[/\\]main[/\\]/, "("),
        )
        .join(" < ");
    const scope = globalThis as unknown as Record<string, (...given: unknown[]) => unknown>;
    for (const name of ["setInterval", "setTimeout"]) {
      const original = scope[name];
      if (!original) continue;
      const wrapped = (
        callback: (...given: unknown[]) => unknown,
        ms: unknown,
        ...rest: unknown[]
      ) => {
        const timer: unknown = original(
          (...given: unknown[]) => {
            if (name === "setTimeout") open.delete(timer);
            return callback(...given);
          },
          ms,
          ...rest,
        );
        open.set(timer, `${name} ${String(ms ?? 0)} ${place()}`);
        return timer;
      };
      for (const key of Reflect.ownKeys(original))
        if (typeof key === "symbol") Object.assign(wrapped, { [key]: original[key as never] });
      scope[name] = wrapped as (...given: never[]) => unknown as (typeof scope)[string];
    }
    for (const name of ["clearInterval", "clearTimeout"]) {
      const original = scope[name];
      if (!original) continue;
      scope[name] = (timer: unknown) => {
        open.delete(timer);
        return original(timer);
      };
    }
  });

export const timerBook = (app: ElectronApplication): Promise<Counts> =>
  app.evaluate(() => {
    const counts: Record<string, number> = {};
    const open = (globalThis as { leftOpenTimers?: Map<unknown, string> }).leftOpenTimers;
    for (const [timer, place] of open ?? []) {
      if ((timer as { _destroyed?: boolean })._destroyed) continue;
      counts[place] = (counts[place] ?? 0) + 1;
    }
    return counts;
  });
