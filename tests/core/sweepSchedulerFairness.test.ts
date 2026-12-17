import { afterEach, describe, expect, test, vi } from "vitest";
import { createSweepScheduler, type SweepMode } from "../../src/core/documents/sweepScheduler";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("full sweeps share the idle budget (#4407)", () => {
  // protects=each of ten folders gets a full sweep within five minutes even when one costs more; fails_when=the floor or a slow folder delays another past five minutes
  test("keeps every folder's full-sweep gap within five minutes under the idle budget", async () => {
    vi.useFakeTimers();
    let cpuMicros = 0;
    vi.spyOn(process, "cpuUsage").mockImplementation((previous?: NodeJS.CpuUsage) => ({
      user: cpuMicros - (previous?.user ?? 0),
      system: 0,
    }));
    const scheduler = createSweepScheduler();
    const starts: number[][] = Array.from({ length: 10 }, () => []);
    const tasks = starts.map((times, index) => ({
      minSweepMs: 1200,
      needsBaseline: () => false,
      consumeActivity: () => false,
      run: async (mode: SweepMode) => {
        if (mode === "full") {
          times.push(performance.now());
          cpuMicros += index === 0 ? 350_000 : 70_000;
        }
        return { changed: false };
      },
    }));
    for (const task of tasks) scheduler.add(task);
    await vi.advanceTimersByTimeAsync(600_000);
    scheduler.requestCheckNow();
    await vi.advanceTimersByTimeAsync(600_000);
    for (const task of tasks) scheduler.remove(task);

    const gaps: number[] = [];
    for (const times of starts) {
      expect(times.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < times.length; i++) {
        gaps.push((times[i] ?? 0) - (times[i - 1] ?? 0));
      }
    }
    expect(Math.max(...gaps)).toBeLessThanOrEqual(300_000);
    expect(cpuMicros / 1000).toBeLessThanOrEqual(1_200_000 * 0.0045 + 350 + 980);
  });

  test("uses the last sweep cost when folders have waited equally long", async () => {
    vi.useFakeTimers();
    let cpuMicros = 0;
    vi.spyOn(process, "cpuUsage").mockImplementation((previous?: NodeJS.CpuUsage) => ({
      user: cpuMicros - (previous?.user ?? 0),
      system: 0,
    }));
    const scheduler = createSweepScheduler({ fullIdleCpuBudget: 1, fullIdleFloorMs: 0 });
    const full: string[] = [];
    const tasks = [
      { name: "slow", cpu: 350_000 },
      { name: "fast", cpu: 70_000 },
    ].map(({ name, cpu }) => ({
      minSweepMs: 150,
      needsBaseline: () => false,
      consumeActivity: () => false,
      run: async (mode: SweepMode) => {
        if (mode === "full") {
          full.push(name);
          cpuMicros += cpu;
        }
        return { changed: false };
      },
    }));
    for (const task of tasks) scheduler.add(task);
    scheduler.requestCheckNow();
    await vi.advanceTimersByTimeAsync(400);
    for (const task of tasks) scheduler.remove(task);
    expect(full.slice(0, 3)).toEqual(["slow", "fast", "fast"]);
  });
});
