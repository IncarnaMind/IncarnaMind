import { describe, expect, it } from "vitest";
import { stoodStill } from "../../e2e/stoodStill";

const ran = { from: 10_000, to: 20_000 };

describe("a failed test on a machine that stood still (#4184)", () => {
  it("names the stretch in which neither process moved", () => {
    expect(stoodStill([{ from: 12_000, to: 15_000 }], [{ from: 12_100, to: 15_050 }], ran)).toEqual(
      { from: 12_100, to: 15_000 },
    );
  });

  it("finds nothing when only one of them was held up", () => {
    expect(stoodStill([{ from: 12_000, to: 15_000 }], [], ran)).toBeUndefined();
    expect(stoodStill([], [{ from: 12_000, to: 15_000 }], ran)).toBeUndefined();
  });

  it("finds nothing when they were held up at different times, or outside the test", () => {
    expect(
      stoodStill([{ from: 12_000, to: 13_500 }], [{ from: 13_000, to: 15_000 }], ran),
    ).toBeUndefined();
    const before = [{ from: 5_000, to: 10_100 }];
    expect(stoodStill(before, before, ran)).toBeUndefined();
  });
});
