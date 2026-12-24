import { readFileSync } from "node:fs";
import type { ElectronApplication, Page } from "@playwright/test";
import { type Counts, sessionOf } from "./leftOpenProbe";

interface TraceEvent {
  ph: string;
  pid: number;
  args?: {
    dumps?: {
      allocators?: Record<string, { attrs?: Record<string, { value?: string | number }> }>;
      process_totals?: Record<string, string>;
    };
  };
}

const mb = (value: string | number | undefined) =>
  Math.round((typeof value === "string" ? Number.parseInt(value, 16) : (value ?? 0)) / 104_857.6) /
  10;

const windowPid = (app: ElectronApplication) =>
  app.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId() ?? 0,
  );

/** The window's own process, by the kind of memory the system lists for it, in MB. */
export async function memoryMap(app: ElectronApplication): Promise<Counts> {
  const pid = await windowPid(app);
  const held: Counts = { "= private": 0 };
  let kind = "";
  for (const line of readFileSync(`/proc/${pid}/smaps`, "utf8").split("\n")) {
    const mapped = /^[0-9a-f]+-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$/.exec(line);
    if (mapped) {
      const name = mapped[2] ?? "";
      kind = `map ${name === "" ? "unnamed" : name.startsWith("/") ? "files" : name} ${mapped[1]}`;
      continue;
    }
    const kept = /^(Private_Dirty|Swap): +(\d+) kB/.exec(line);
    if (!kept) continue;
    held[kind] = (held[kind] ?? 0) + Number(kept[2]);
    held["= private"] = (held["= private"] ?? 0) + Number(kept[2]);
  }
  return Object.fromEntries(
    Object.entries(held).map(([name, kb]) => [name, Math.round(kb / 102.4) / 10]),
  );
}

export type Ask = "light" | "detailed";

/** The same by Chromium's allocators. */
export async function allocators(
  app: ElectronApplication,
  page: Page,
  levelOfDetail: Ask,
): Promise<Counts> {
  const pid = await windowPid(app);
  const session = await sessionOf(app, page);
  const events: TraceEvent[] = [];
  const collect = ({ value }: { value: object[] }) => events.push(...(value as TraceEvent[]));
  session.on("Tracing.dataCollected", collect);
  await session.send("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: {
      includedCategories: ["disabled-by-default-memory-infra"],
      excludedCategories: ["*"],
      memoryDumpConfig: { triggers: [] } as object as Record<string, string>,
    },
  });
  await session.send("Tracing.requestMemoryDump", { deterministic: false, levelOfDetail });
  const complete = new Promise((done) => session.once("Tracing.tracingComplete", done));
  await session.send("Tracing.end");
  await complete;
  session.off("Tracing.dataCollected", collect);
  const held: Counts = {};
  for (const event of events) {
    if (event.ph !== "v" || event.pid !== pid) continue;
    for (const [name, { attrs }] of Object.entries(event.args?.dumps?.allocators ?? {})) {
      if (
        name.split("/").length > 4 ||
        /0x|\/global|bucket|segment|resource_|\/__|provider_/.test(name)
      )
        continue;
      const size = mb(attrs?.size?.value);
      if (size >= 0.3) held[name] = size;
    }
  }
  return held;
}

/** The memory Chromium gives back when the computer runs short. */
export async function runShort(app: ElectronApplication, page: Page) {
  const session = await sessionOf(app, page);
  await session.send("Memory.simulatePressureNotification", { level: "critical" });
  await page.waitForTimeout(5_000);
}
