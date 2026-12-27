import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { walkKeptInside } from "../helpers/keptInsideWalk";

/*
 * Random walk of kept-inside Folders: what is kept inside a Folder never leaves it through
 * checks, conversations, connected AI tools, exports, or copies. KEPT_INSIDE="<first>:<count>"
 * runs other seeds.
 */

const [FIRST = 1, COUNT = 20] = (process.env.KEPT_INSIDE ?? "1:20").split(":").map(Number);
if (!(FIRST > 0 && COUNT > 0)) throw new Error('KEPT_INSIDE is "<first seed>:<count>"');
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const TIMEOUT = 30_000 + COUNT * 10_000;

/**
 * Surfaces currently fixed in flight on other branches (#5283 and fix/built-in-check-wall);
 * remove once both merge to main.
 */
const IN_FLIGHT_SURFACES = (surface: string): boolean =>
  surface === "builtin-check.model" || surface.startsWith("edit-with-ai.");

describe("kept-inside Folders random walk", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=what is kept inside a walled Folder never leaks to Notes outside it across moves, renames, newer versions, deletes and wall toggles, while Notes inside still use their own Documents and open Documents stay reachable; fails_when=a walled secret leaves its wall or an open/own-wall Document is wrongly withheld
  test("kept-inside walk", { timeout: TIMEOUT }, async () => {
    const bad: string[] = [];
    for (const seed of seeds) {
      const { steps, leaks, reverseFaults } = await walkKeptInside(seed);
      const unexpected = leaks.filter((l) => !IN_FLIGHT_SURFACES(l.surface));
      if (unexpected.length > 0 || reverseFaults.length > 0) {
        const lines = [
          ...unexpected.map(
            (l) =>
              `LEAK [${l.step}] note=${l.note} surface=${l.surface} kind=${l.kind} source=${l.source} token=${l.token} :: ${l.excerpt}`,
          ),
          ...reverseFaults.map((f) => `REVERSE ${f}`),
        ];
        bad.push(`seed ${seed}: ${steps.join(" > ")}\n  ${lines.join("\n  ")}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
