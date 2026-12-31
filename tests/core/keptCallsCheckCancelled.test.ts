import { describe, expect, test } from "vitest";
import { keptCall } from "../helpers/keptCalls/call";
import { compare } from "../helpers/keptCalls/compare";
import { type Plan, planOf } from "../helpers/keptCalls/plan";

const shortPlan = (seed: number, happenings: Plan["happenings"]): Plan => ({
  ...planOf(seed, 0.25),
  together: true,
  happenings,
});

const screenFaults = (kept: Awaited<ReturnType<typeof keptCall>>) =>
  compare(kept)
    .found.filter(({ fault }) => fault === "the screen")
    .map(({ says }) => says);

describe("keptCall Note check cancellation", () => {
  test("accepts a Note check cancelled because the Note was deleted while it ran", async () => {
    const kept = await keptCall(
      shortPlan(1537095, [
        {
          atMs: 1_000,
          says: "add Documents, check the Note, then delete the Note while the check runs",
          async happen(world) {
            await world.addDocuments();
            await world.checkNote();
            await world.deleteNote(500);
          },
        },
      ]),
    );
    expect(screenFaults(kept)).toEqual([]);
  }, 60_000);

  test("stays green when the Note check runs without deleting the Note", async () => {
    const kept = await keptCall(
      shortPlan(1537095, [
        {
          atMs: 1_000,
          says: "add Documents and check the Note without deleting it",
          async happen(world) {
            await world.addDocuments();
            await world.checkNote();
          },
        },
      ]),
    );
    expect(screenFaults(kept)).toEqual([]);
  }, 60_000);

  test("still reports a fault when a Note check is cancelled for another reason", async () => {
    const kept = await keptCall(
      shortPlan(1537095, [
        {
          atMs: 1_000,
          says: "cancel the running Note check without deleting the Note, then delete later",
          async happen(world) {
            await world.addDocuments();
            await world.checkNote();
            await world.core.cancelCheck("check-0");
            await world.goOn(1_000);
            await world.deleteNote(500);
          },
        },
      ]),
    );
    expect(screenFaults(kept)).toContain("the check of the Note ended cancelled");
  }, 60_000);
});
