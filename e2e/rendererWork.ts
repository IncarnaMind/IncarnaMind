import type { Page } from "@playwright/test";

/**
 * Reads the milliseconds of processor time the window's own tasks have taken: time the computer
 * gave to other programs isn't counted, as a clock would count it.
 */
export async function rendererWork(window: Page) {
  const cdp = await window.context().newCDPSession(window);
  await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
  return {
    async readMs(): Promise<number> {
      const { metrics } = (await cdp.send("Performance.getMetrics")) as {
        metrics: { name: string; value: number }[];
      };
      return (metrics.find((each) => each.name === "TaskDuration")?.value ?? 0) * 1000;
    },
    stop: () => cdp.detach(),
  };
}

/** What `during` gives, and the processor time the window's own tasks took meanwhile. */
export async function withRendererWork<T>(
  window: Page,
  during: () => Promise<T>,
): Promise<{ value: T; workMs: number }> {
  const work = await rendererWork(window);
  try {
    const before = await work.readMs();
    const value = await during();
    return { value, workMs: Math.max(0, (await work.readMs()) - before) };
  } finally {
    await work.stop();
  }
}
