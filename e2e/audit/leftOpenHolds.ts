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

/** What the window's own process holds, by Chromium's allocators, in MB. */
export async function whatTheWindowHolds(app: ElectronApplication): Promise<Counts> {
  const { file, pid } = await app.evaluate(async ({ BrowserWindow, contentTracing }) => {
    const pid = BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId() ?? 0;
    await contentTracing.startRecording({
      included_categories: ["disabled-by-default-memory-infra"],
      excluded_categories: ["*"],
      memory_dump_config: {
        triggers: [
          { mode: "detailed", periodic_interval_ms: 2_000, min_time_between_dumps_ms: 2_000 },
        ],
      },
    });
    await new Promise((done) => setTimeout(done, 5_000));
    return { file: await contentTracing.stopRecording(), pid };
  });
  const events = (JSON.parse(readFileSync(file, "utf8")) as { traceEvents: TraceEvent[] })
    .traceEvents;
  const held: Counts = {};
  for (const event of events) {
    if (event.ph !== "v" || event.pid !== pid) continue;
    const totals = event.args?.dumps?.process_totals;
    if (totals?.private_footprint_bytes) held["= private"] = mb(totals.private_footprint_bytes);
    for (const [name, { attrs }] of Object.entries(event.args?.dumps?.allocators ?? {})) {
      if (name.split("/").length > 4 || /0x|\/global|bucket|segment/.test(name)) continue;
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
