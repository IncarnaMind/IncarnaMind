/**
 * An older version's data folder brought to this version by a start that is stopped, or refused a
 * write, and started again (#5195). The Upgrade pass (`upgrade.yml`) gives it folders the earlier
 * release filled, in STOP_SNAPSHOTS, separated by commas; without them there is nothing to update.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Built, buildStoppedApp, inTurns, removeStoppedApp } from "../helpers/stoppedApp/run";
import { stoppedUpdate, updateReference } from "../helpers/stoppedApp/update";

const SNAPSHOTS = (process.env.STOP_SNAPSHOTS ?? "").split(",").filter(Boolean);
const SEED = Number(process.env.STOP_SEED ?? 5195);
const CASES = Number(process.env.STOP_CASES ?? 60);

describe.skipIf(SNAPSHOTS.length === 0)("An older version's data", () => {
  let built: Built;
  beforeAll(async () => {
    built = await buildStoppedApp();
  }, 120_000);
  afterAll(() => removeStoppedApp(built));

  // protects=an update stopped anywhere, or refused a write, ends at the next start with everything the older version kept; fails_when=a migration is stored in part, or what a first start does after it isn't taken up again; no_claim=older versions other than the one that filled the folder.
  test.each(SNAPSHOTS)(
    "comes over whole, wherever the update is stopped: %s",
    async (snapshot) => {
      const whole = await updateReference(built, snapshot);
      expect(whole.problems).toEqual([]);
      const cases = await inTurns(
        Array.from(
          { length: CASES },
          (_, at) => () => stoppedUpdate(built, whole, snapshot, SEED * 1_000 + at),
        ),
        2,
      );
      expect(cases.filter(({ problems }) => problems.length > 0)).toEqual([]);
    },
    600_000 + CASES * 60_000,
  );
});
