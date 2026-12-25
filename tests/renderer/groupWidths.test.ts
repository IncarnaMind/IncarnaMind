import { describe, expect, test } from "vitest";
import {
  GROUP_MIN_WIDTH,
  groupsMergedAt,
  leastOfPair,
  sharesWithLeast,
} from "../../src/renderer/src/groupWidths";

describe("the groups", () => {
  test("merge in a narrow window, or when the card is narrower than a 1,000px window gives it", () => {
    expect(groupsMergedAt(999, 900)).toBe(true);
    expect(groupsMergedAt(1440, null)).toBe(false);
    expect(groupsMergedAt(1280, 648)).toBe(true);
    expect(groupsMergedAt(1280, 964)).toBe(false);
    expect(groupsMergedAt(1000, 736)).toBe(false);
  });

  test("merge rather than squeeze when the card can't give each group its least width, the first its lead and the last its trail too", () => {
    // Three groups, their two 1px dividers and the first's sidebar button.
    const three = 3 * GROUP_MIN_WIDTH + 2 + 42;
    expect(groupsMergedAt(1440, three, 3, 42)).toBe(false);
    expect(groupsMergedAt(1440, three - 1, 3, 42)).toBe(true);
    // The traffic lights beside the sidebar's button ask for more of the same card.
    expect(groupsMergedAt(1440, three, 3, 110)).toBe(true);
    // So do Windows' window buttons, over the last group's strip.
    expect(groupsMergedAt(1440, three, 3, 42, 134)).toBe(true);
    expect(groupsMergedAt(1440, three + 134, 3, 42, 134)).toBe(false);
    // Two always fit a card that keeps them apart.
    expect(groupsMergedAt(1000, 736, 2, 110)).toBe(false);
  });

  test("side by side are dragged down to each one's own least width, or to half where both don't fit (#5175)", () => {
    expect(leastOfPair(348, 306, 654)).toEqual([348, 306]);
    expect(leastOfPair(348, 306, 900)).toEqual([348, 306]);
    expect(leastOfPair(348, 306, 640)).toEqual([320, 306]);
    expect(leastOfPair(348, 306, 500)).toEqual([250, 250]);
  });

  test("are never drawn under their least width where the card holds them all, however the kept shares divide it (#5175)", () => {
    const least = [GROUP_MIN_WIDTH + 42, GROUP_MIN_WIDTH, GROUP_MIN_WIDTH];
    for (const kept of [
      [0.5, 0.25, 0.25],
      [0.76, 0.12, 0.12],
      [0.1, 0.1, 0.8],
    ]) {
      const drawn = sharesWithLeast(kept, least, 1022);
      expect(drawn.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 6);
      for (const [index, share] of drawn.entries())
        expect(Math.round(share * 1022)).toBeGreaterThanOrEqual(least[index] ?? 0);
    }
    expect(sharesWithLeast([0.5, 0.25, 0.25], least, 1600)).toEqual([0.5, 0.25, 0.25]);
  });
});
