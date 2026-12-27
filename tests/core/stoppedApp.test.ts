/**
 * The app stopped at any moment, or refused a write, and opened again (#5195): the core runs in a
 * process of its own on a real data folder, follows a seeded day of work, and what the next start
 * finds is compared with what the first one said was kept. STOP_SEED=7 follows another day, and
 * STOP_DAYS=24 STOP_CASES=12 more of them, as the Nightly does.
 */
import { rmSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  type Built,
  buildStoppedApp,
  inTurns,
  newFolder,
  referenceOf,
  removeStoppedApp,
  start,
  stoppedOnce,
} from "../helpers/stoppedApp/run";

const SEED = Number(process.env.STOP_SEED ?? 5195);
const DAYS = Number(process.env.STOP_DAYS ?? 1);
const CASES = Number(process.env.STOP_CASES ?? 8);
const TOGETHER = Number(process.env.STOP_TOGETHER ?? 2);

let built: Built;
beforeAll(async () => {
  built = await buildStoppedApp();
}, 120_000);
afterAll(() => removeStoppedApp(built));

// protects=however the app ends, or a write fails, it opens again by itself with everything it said was kept, nothing doubled, half done, still at work or left over, and a file of the User's whole; fails_when=a change is stored in more than one write, a write isn't cleared up after, or work a stop cut off is neither taken up again nor said; no_claim=what the window holds, a power cut, and moments other seeds reach.
test.each(Array.from({ length: DAYS }, (_, day) => SEED * 1_000 + day))(
  "keeps what it said it kept, wherever it is stopped: day %i",
  async (seed) => {
    const steps = 10 + (seed % 15);
    const day = await referenceOf(built, seed, steps);
    expect(day.problems).toEqual([]);
    const cases = await inTurns(
      Array.from({ length: CASES }, (_, at) => () => stoppedOnce(built, day, seed, steps, at)),
      TOGETHER,
    );
    expect(cases.filter(({ problems }) => problems.length > 0)).toEqual([]);
  },
  // Each case starts the app two or three times, and one that finds something waits for it.
  120_000 + CASES * 30_000,
);

test("day 1495015 checkFile ends promptly when the database is held for good", async () => {
  const folder = newFolder();
  try {
    const from = Date.now();
    const worked = await start(
      built,
      {
        mode: "work",
        folder,
        run: 0,
        seed: 1495015,
        steps: 20,
        fault: { kind: "held", at: 104, writes: Number.MAX_SAFE_INTEGER },
      },
      30_000,
    );
    expect(worked.said.some((each) => each.said === "stuck")).toBe(false);
    expect(worked.said.some((each) => each.said === "over")).toBe(true);
    expect(Date.now() - from).toBeLessThan(20_000);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 60_000);
