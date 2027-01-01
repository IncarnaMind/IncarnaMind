import { describe, expect, test } from "vitest";
import { EXPECTED_SLEEP_WALK_SCENARIOS, runSleepAndClockSeed } from "../helpers/sleepAndClockWalk";

function parseSeeds(spec: string | undefined): number[] {
  if (!spec) return [1, 2];
  const [startStr, countStr] = spec.split(":");
  const start = Number(startStr);
  const count = Number(countStr ?? "1");
  if (!Number.isInteger(start) || !Number.isInteger(count) || start < 1 || count < 1) {
    throw new Error(`Invalid SLEEP_CLOCK_WALK=${spec}; expected "<start>:<count>".`);
  }
  return Array.from({ length: count }, (_, i) => start + i);
}

describe("sleep, wake, clock moves, midnight, timezone and DST seeded walk", () => {
  const seeds = parseSeeds(process.env.SLEEP_CLOCK_WALK);

  test(`sleep and clock walk (${seeds[0]}..${seeds.at(-1)}, ${seeds.length} seeds)`, {
    timeout: Math.max(60_000, seeds.length * 10_000),
  }, async () => {
    const failures: string[] = [];
    let minScenarios = Number.POSITIVE_INFINITY;
    let maxScenarios = 0;
    let totalScenarios = 0;
    for (const seed of seeds) {
      const report = await runSleepAndClockSeed(seed);
      const ran = report.scenarios.length;
      minScenarios = Math.min(minScenarios, ran);
      maxScenarios = Math.max(maxScenarios, ran);
      totalScenarios += ran;
      if (ran !== EXPECTED_SLEEP_WALK_SCENARIOS) {
        failures.push(
          `seed ${seed} (${report.sleepMinutes}m): ran ${ran}/${EXPECTED_SLEEP_WALK_SCENARIOS} scenarios`,
        );
      }
      if (report.faults.length > 0) {
        failures.push(`seed ${seed} (${report.sleepMinutes}m): ${report.faults.join(" | ")}`);
      }
    }
    console.info(
      `sleepAndClockWalk: ${seeds.length} seeds, ${totalScenarios} scenario runs (${minScenarios}..${maxScenarios} per seed)`,
    );
    expect(failures).toEqual([]);
  });
});
