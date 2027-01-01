import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { logStalls, logStuckWindows } from "../../src/main/stalls";

const said: string[] = [];
const say = (event: string, fields?: object) => said.push(`${event} ${JSON.stringify(fields)}`);
const logger = { info: say, warn: say, error: say };

beforeEach(() => {
  said.length = 0;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** The clock goes on with no tick, as when one call holds the process. */
const hold = (ms: number) => {
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now + ms);
  vi.advanceTimersByTime(1000);
  vi.mocked(performance.now).mockRestore();
};

// protects=a tester's "it froze" shows in the log, with how long and whether the app was busy; fails_when=a held main process leaves no line, or every busy second leaves one
test("a main process that stood still is logged, a short hold isn't", () => {
  const end = logStalls(new EventEmitter() as never, logger);
  vi.advanceTimersByTime(5000);
  hold(3000);
  expect(said).toEqual([]);
  hold(12_000);
  expect(said).toHaveLength(1);
  expect(said[0]).toMatch(/^app\.stalled \{"stalledMs":\d{4,5},"cpuMs":\d+\}$/);
  end();
});

// protects=a night's sleep doesn't read as a freeze; fails_when=the tick after a sleep logs one, before or after the computer says it is awake
test("the time the computer slept is no stall", () => {
  const power = new EventEmitter();
  const end = logStalls(power as never, logger);
  power.emit("suspend");
  hold(3_600_000);
  power.emit("resume");
  vi.advanceTimersByTime(3000);
  expect(said).toEqual([]);
  end();
});

// protects=a window that stopped answering is in the log by its page, with how long it took; fails_when=no line, a line for one that was never stuck, or its address with what it holds
test("a window that stopped answering is logged, and once it answers again", () => {
  const app = new EventEmitter();
  logStuckWindows(app as never, logger, (url) => url.split("/").at(-1)?.split("?")[0] ?? "");
  const window = Object.assign(new EventEmitter(), {
    webContents: { getURL: () => "file:///app/index.html?note=secret" },
  });
  app.emit("browser-window-created", {}, window);
  window.emit("responsive");
  expect(said).toEqual([]);
  window.emit("unresponsive");
  vi.advanceTimersByTime(8000);
  window.emit("responsive");
  expect(said).toEqual([
    'window.unresponsive {"page":"index.html"}',
    'window.responsive {"page":"index.html","afterMs":8000}',
  ]);
});
