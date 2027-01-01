/**
 * Seeded at-once walk: two windows, the Note's own AI, and an outside program acting in random
 * and overlapping order on one Note and its files (typing, formatting, tables, accept/reject,
 * per-window Undo/Redo, running Checks, comments, rename/move/delete/restore, Checkpoints,
 * mutated/deleted cited files, and Folders set kept-inside while a program writes).
 *
 * AT_ONCE_WALK="<first seed>:<count>" runs other seed ranges (default 1:6 in CI).
 */
import { describe, expect, test } from "vitest";
import { walkAtOnce } from "../helpers/atOnceWalk";

const [FIRST = 1, COUNT = 6] = (process.env.AT_ONCE_WALK ?? "1:6").split(":").map(Number);
if (!Number.isSafeInteger(FIRST) || FIRST < 0 || !Number.isSafeInteger(COUNT) || COUNT < 1) {
  throw new Error('AT_ONCE_WALK must be "<first seed>:<count>"');
}
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const WALK_TIMEOUT = 60_000 + COUNT * 20_000;

describe("at-once concurrent walk", () => {
  test("windows, Note AI, and outside program stay convergent, keep words once, isolate Undo, refuse cleanly, keep truthful verdicts, and hold access boundaries", {
    timeout: WALK_TIMEOUT,
  }, async () => {
    const failures: string[] = [];
    for (const seed of seeds) {
      const result = await walkAtOnce(seed);
      if (result.faults.length > 0) {
        failures.push(
          `seed ${seed} (${result.language}, ${result.faults.length} faults):\n` +
            result.faults.map((f) => `  [${f.step}] (${f.category}) ${f.detail}`).join("\n"),
        );
      }
    }
    expect(failures).toEqual([]);
  });
});
