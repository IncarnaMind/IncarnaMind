import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import type { CDPSession, ElectronApplication, Page } from "@playwright/test";
import { folderSize } from "../../src/main/programMeter";
import { measureIdleCpuAndLoops, measureMemory } from "./helpers";

const command = promisify(execFile);

export function trend(values: readonly number[]): "too-few" | "rising" | "level" | "varies" {
  if (values.length < 3) return "too-few";
  if (values.every((value, index) => index === 0 || value > (values[index - 1] ?? value)))
    return "rising";
  const last = values.slice(-3);
  if (last.every((value) => value === last[0])) return "level";
  return "varies";
}

export function exceededLimits(
  values: Readonly<Record<string, number | null>>,
  limits: Readonly<Record<string, number>>,
): string[] {
  return Object.entries(limits).flatMap(([name, limit]) => {
    const value = values[name];
    if (typeof value !== "number" || !Number.isFinite(value)) return [`${name}: not measured`];
    return value > limit ? [`${name}: ${value} exceeds ${limit}`] : [];
  });
}

async function childrenOf(pid: number): Promise<number[]> {
  try {
    const { stdout } =
      process.platform === "win32"
        ? await command("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${pid}').ProcessId`,
          ])
        : await command("pgrep", ["-P", String(pid)]);
    return stdout
      .split(/\s+/)
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0);
  } catch (error) {
    if (process.platform !== "win32" && (error as { code?: string | number }).code === 1) return [];
    throw error;
  }
}

async function processTree(root: number): Promise<number[]> {
  const found = new Set([root]);
  const pending = [root];
  while (pending.length) {
    const parent = pending.shift();
    if (parent === undefined) break;
    for (const child of await childrenOf(parent)) {
      if (!found.has(child)) {
        found.add(child);
        pending.push(child);
      }
    }
  }
  return [...found];
}

async function residentBytes(pid: number): Promise<number | null> {
  if (process.platform === "linux") {
    try {
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      const kb = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)?.[1];
      return kb ? Number(kb) * 1024 : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  try {
    const { stdout } =
      process.platform === "win32"
        ? await command("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-Process -Id ${pid} -ErrorAction Stop).WorkingSet64`,
          ])
        : await command("ps", ["-p", String(pid), "-o", "rss="]);
    if (!stdout.trim()) return null;
    const value = Number(stdout.trim());
    return Number.isFinite(value) ? value * (process.platform === "darwin" ? 1024 : 1) : null;
  } catch (error) {
    if ((error as { code?: number }).code === 1) return null;
    throw error;
  }
}

async function processName(pid: number): Promise<string | null> {
  try {
    if (process.platform === "linux") {
      const name = (await readFile(`/proc/${pid}/comm`, "utf8")).trim();
      return name || null;
    }
    const { stdout } =
      process.platform === "win32"
        ? await command("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-Process -Id ${pid} -ErrorAction Stop).ProcessName`,
          ])
        : await command("ps", ["-p", String(pid), "-o", "comm="]);
    const name = stdout.trim();
    return name ? basename(name) : null;
  } catch (error) {
    if (process.platform === "linux" && (error as NodeJS.ErrnoException).code === "ENOENT")
      return null;
    if (process.platform !== "linux" && (error as { code?: number }).code === 1) return null;
    throw error;
  }
}

export function macOpenFiles(stdout: string): string[] {
  const names: string[] = [];
  let descriptor = false;
  let regular = false;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("f")) {
      descriptor = /^f\d+$/.test(line);
      regular = false;
    } else if (line.startsWith("t")) regular = descriptor && line === "tREG";
    else if (regular && line.startsWith("n")) names.push(basename(line.slice(1)));
  }
  return names.sort();
}

export async function openFiles(pid: number): Promise<{
  count: number | null;
  names: string[];
  handles?: number;
  unresolved?: string[];
  diagnostics?: { visited: number; duplicated: number; disk: number; samples: string[] };
}> {
  if (process.platform === "linux") {
    const folder = `/proc/${pid}/fd`;
    const names: string[] = [];
    for (const entry of await readdir(folder)) {
      const file = join(folder, entry);
      try {
        if ((await stat(file)).isFile()) names.push(basename(await readlink(file)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return { count: names.length, names: names.sort() };
  }
  if (process.platform === "darwin") {
    const { stdout } = await command("lsof", ["-a", "-p", String(pid), "-Fftn"]);
    const names = macOpenFiles(stdout);
    return { count: names.length, names };
  }
  const { stdout } = await command(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      join(process.cwd(), "e2e", "stress", "windowsFiles.ps1"),
      String(pid),
    ],
    { timeout: 30_000 },
  );
  const result = JSON.parse(stdout) as {
    count?: unknown;
    names?: unknown;
    handles?: unknown;
    unresolved?: unknown;
    visited?: unknown;
    duplicated?: unknown;
    disk?: unknown;
    samples?: unknown;
  };
  if (
    !Array.isArray(result.names) ||
    !result.names.every((name: unknown) => typeof name === "string") ||
    !Array.isArray(result.unresolved) ||
    !result.unresolved.every((reason: unknown) => typeof reason === "string") ||
    (result.unresolved.length === 0
      ? result.count !== result.names.length
      : result.count !== null) ||
    typeof result.handles !== "number" ||
    !Number.isSafeInteger(result.handles) ||
    typeof result.visited !== "number" ||
    typeof result.duplicated !== "number" ||
    typeof result.disk !== "number" ||
    !Array.isArray(result.samples) ||
    !result.samples.every((sample: unknown) => typeof sample === "string")
  )
    throw new Error(`Open files could not be measured for ${pid}.`);
  return {
    count: result.unresolved.length === 0 ? result.names.length : null,
    names: result.names,
    handles: result.handles,
    unresolved: result.unresolved,
    diagnostics: {
      visited: result.visited,
      duplicated: result.duplicated,
      disk: result.disk,
      samples: result.samples,
    },
  };
}

const bytesAt = async (file: string) =>
  (
    await stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    })
  )?.size ?? 0;

export async function minuteIdle(app: ElectronApplication, window: Page) {
  const started = performance.now();
  const samples = [];
  do {
    samples.push(await measureIdleCpuAndLoops(app, window));
  } while (performance.now() - started < 60_000);
  return { elapsedMs: Math.round(performance.now() - started), samples };
}

export async function forceGc(app: ElectronApplication, cdp: CDPSession) {
  await cdp.send("HeapProfiler.collectGarbage");
  return app.evaluate(() => {
    const v8 = process.getBuiltinModule("node:v8") as typeof import("node:v8") | undefined;
    const vm = process.getBuiltinModule("node:vm") as typeof import("node:vm") | undefined;
    if (!v8 || !vm) throw new Error("The main process cannot force garbage collection.");
    v8.setFlagsFromString("--expose-gc");
    (vm.runInNewContext("gc") as () => void)();
    return process.memoryUsage();
  });
}

export async function measureDay(app: ElectronApplication, cdp: CDPSession, data: string) {
  const main = await forceGc(app, cdp);
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: Array<{ name: string; value: number }>;
  };
  const performanceMetrics = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  const dom = (await cdp.send("Memory.getDOMCounters")) as {
    documents: number;
    nodes: number;
    jsEventListeners: number;
  };
  const elements = (await cdp.send("Runtime.evaluate", {
    expression: 'document.querySelectorAll("*").length',
    returnByValue: true,
  })) as { result: { value?: unknown } };
  if (typeof elements.result.value !== "number")
    throw new Error("Page elements were not measured.");
  const electron = await app.evaluate(({ app: application }) =>
    application.getAppMetrics().map((item) => ({
      pid: item.pid,
      type: item.type,
      name: item.name ?? "",
      workingSetKb: item.memory.workingSetSize,
    })),
  );
  const root = app.process().pid;
  if (!root) throw new Error("The app process has no PID.");
  const pids = [...new Set([...(await processTree(root)), ...electron.map(({ pid }) => pid)])];
  const processes = await Promise.all(
    pids.map(async (pid) => ({
      pid,
      name: await processName(pid),
      residentBytes: await residentBytes(pid),
      ...(await openFiles(pid)),
    })),
  );
  const dataBytes = await folderSize(data);
  const dataParts = Object.fromEntries(
    await Promise.all(
      (await readdir(data, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() || entry.isFile())
        .map(async (entry) => [
          entry.name,
          entry.isDirectory()
            ? await folderSize(join(data, entry.name))
            : await bytesAt(join(data, entry.name)),
        ]),
    ),
  );
  const logs = join(data, "logs");
  if (!(await stat(logs)).isDirectory()) throw new Error("The log folder is not a directory.");
  const logBytes = await folderSize(logs);
  const databaseBytes = await bytesAt(join(data, "incarnamind.db"));
  if (
    !Number.isFinite(dataBytes) ||
    !Number.isFinite(logBytes) ||
    Object.values(dataParts).some((bytes) => !Number.isFinite(bytes)) ||
    databaseBytes === 0
  )
    throw new Error("The data folder, log, or database could not be measured.");
  return {
    main,
    memory: await measureMemory(app),
    electron,
    processes,
    dom: { ...dom, elements: elements.result.value },
    heapBytes: performanceMetrics.JSHeapUsedSize ?? null,
    dataBytes,
    dataParts,
    logBytes,
    databaseBytes,
    walBytes: await bytesAt(join(data, "incarnamind.db-wal")),
  };
}

export async function takeHeap(cdp: CDPSession, file: string): Promise<void> {
  const stream = createWriteStream(file);
  const chunk = ({ chunk: text }: { chunk: string }) => {
    stream.write(text);
  };
  cdp.on("HeapProfiler.addHeapSnapshotChunk", chunk);
  try {
    await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  } finally {
    cdp.off("HeapProfiler.addHeapSnapshotChunk", chunk);
    stream.end();
    await finished(stream);
  }
}

export async function takeDatabase(data: string, file: string): Promise<void> {
  const db = new DatabaseSync(join(data, "incarnamind.db"), { readOnly: true });
  try {
    await backup(db, file);
  } finally {
    db.close();
  }
}

export async function heapClasses(
  file: string,
): Promise<Map<string, { count: number; bytes: number }>> {
  const snapshot = JSON.parse(await readFile(file, "utf8")) as {
    snapshot: { meta: { node_fields: string[] } };
    nodes: number[];
    strings: string[];
  };
  const fields = snapshot.snapshot.meta.node_fields;
  const nameAt = fields.indexOf("name");
  const sizeAt = fields.indexOf("self_size");
  if (nameAt < 0 || sizeAt < 0) throw new Error("Heap snapshot has no name or size.");
  const classes = new Map<string, { count: number; bytes: number }>();
  for (let i = 0; i < snapshot.nodes.length; i += fields.length) {
    const name = snapshot.strings[snapshot.nodes[i + nameAt] ?? 0] ?? "";
    const item = classes.get(name) ?? { count: 0, bytes: 0 };
    item.count += 1;
    item.bytes += snapshot.nodes[i + sizeAt] ?? 0;
    classes.set(name, item);
  }
  return classes;
}

export async function heapRetainers(file: string, targetNames: readonly string[]) {
  const snapshot = JSON.parse(await readFile(file, "utf8")) as {
    snapshot: {
      meta: { node_fields: string[]; edge_fields: string[]; edge_types: Array<string[] | string> };
    };
    nodes: number[];
    edges: number[];
    strings: string[];
  };
  const nodeFields = snapshot.snapshot.meta.node_fields;
  const edgeFields = snapshot.snapshot.meta.edge_fields;
  const nameAt = nodeFields.indexOf("name");
  const countAt = nodeFields.indexOf("edge_count");
  const toAt = edgeFields.indexOf("to_node");
  const edgeNameAt = edgeFields.indexOf("name_or_index");
  const typeAt = edgeFields.indexOf("type");
  if ([nameAt, countAt, toAt, edgeNameAt, typeAt].some((at) => at < 0))
    throw new Error("Heap snapshot has no edge information.");
  const types = snapshot.snapshot.meta.edge_types[typeAt];
  if (!Array.isArray(types)) throw new Error("Heap snapshot has no edge types.");
  const wanted = new Set(targetNames);
  const holders = new Map<string, number>();
  let edge = 0;
  for (let node = 0; node < snapshot.nodes.length; node += nodeFields.length) {
    const holder = snapshot.strings[snapshot.nodes[node + nameAt] ?? 0] ?? "";
    const count = snapshot.nodes[node + countAt] ?? 0;
    for (let n = 0; n < count; n += 1, edge += edgeFields.length) {
      const kind = types[snapshot.edges[edge + typeAt] ?? 0] ?? "";
      if (kind === "weak") continue;
      const target = snapshot.edges[edge + toAt] ?? 0;
      const name = snapshot.strings[snapshot.nodes[target + nameAt] ?? 0] ?? "";
      if (!wanted.has(name)) continue;
      const raw = snapshot.edges[edge + edgeNameAt] ?? 0;
      const field =
        kind === "element" || kind === "hidden" ? String(raw) : (snapshot.strings[raw] ?? "");
      const key = JSON.stringify({ target: name, holder, kind, field });
      holders.set(key, (holders.get(key) ?? 0) + 1);
    }
  }
  return [...holders]
    .map(([key, count]) => ({
      ...(JSON.parse(key) as { target: string; holder: string; kind: string; field: string }),
      count,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 100);
}
