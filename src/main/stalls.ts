/**
 * Says in the log when the app stood still: a window that stopped answering, by its page, and the
 * main process, which every window waits for. Nothing else tells of it once it goes on (#PLACE).
 */
import type { App, PowerMonitor } from "electron";
import type { Logger } from "../core/adapters";

const TICK_MS = 1000;
/** Shorter ones come with a busy computer. */
const STALLED_MS = 5000;

export function logStuckWindows(
  app: Pick<App, "on">,
  logger: Logger,
  pageOf: (url: string) => string,
): void {
  app.on("browser-window-created", (_event, window) => {
    let since: number | null = null;
    const page = () => pageOf(window.webContents.getURL());
    window.on("unresponsive", () => {
      since ??= performance.now();
      logger.warn("window.unresponsive", { page: page() });
    });
    window.on("responsive", () => {
      if (since === null) return;
      logger.info("window.responsive", {
        page: page(),
        afterMs: Math.round(performance.now() - since),
      });
      since = null;
    });
  });
}

/**
 * A tick that comes late is a main process that was busy or waited; `cpuMs` says which. The time the
 * computer slept is no stall. Returns a function that ends it.
 */
export function logStalls(power: Pick<PowerMonitor, "on">, logger: Logger): () => void {
  let at = performance.now();
  let cpu = process.cpuUsage();
  let asleep = false;
  const restart = () => {
    at = performance.now();
    cpu = process.cpuUsage();
  };
  power.on("suspend", () => {
    asleep = true;
  });
  power.on("resume", () => {
    asleep = false;
    restart();
  });
  const timer = setInterval(() => {
    const stalledMs = Math.round(performance.now() - at - TICK_MS);
    if (stalledMs >= STALLED_MS && !asleep) {
      const { user, system } = process.cpuUsage(cpu);
      logger.warn("app.stalled", { stalledMs, cpuMs: Math.round((user + system) / 1000) });
    }
    restart();
  }, TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
