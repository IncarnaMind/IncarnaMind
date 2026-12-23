import { describe, expect, test } from "vitest";
import { TOTAL_CASES, totalOf } from "../../eval/ownAiLive/checkTotalsCases";
import { totalSums } from "../../src/shared/totalSum";

/** What the code makes of a case's last total: a gap the AI is asked about, a right sum, or nothing. */
const readBy = (rows: readonly (readonly string[])[], marked: boolean) => {
  const sums = totalSums(
    rows.map((cells, row) => ({
      slots: cells.map((text) => ({
        text,
        header: marked && row === 0,
        across: false,
        down: false,
        span: 1,
      })),
    })),
  );
  const last = sums.find((sum) => sum.row === rows.length - 1);
  return last ? (last.agrees ? "agrees" : "gap") : "silent";
};

describe.each(["en", "zh"] as const)("the totals a real run is measured on (%s)", (lang) => {
  const cases = TOTAL_CASES[lang];
  test.each([true, false])(
    "each reaches the AI, or doesn't, as its kind says (marked: %s)",
    (marked) => {
      const not = cases.filter(
        ({ kind, rows }) => (readBy(rows, marked) === "gap") !== (kind !== "quiet"),
      );
      expect(not.map((each) => [each.caption, readBy(each.rows, marked)])).toEqual([]);
    },
  );

  test("there are more than twenty wrong ones and twenty that are no sum, each with its own figure", () => {
    const count = (kind: string) => cases.filter((each) => each.kind === kind).length;
    expect(count("wrong")).toBeGreaterThanOrEqual(20);
    expect(count("other")).toBeGreaterThanOrEqual(20);
    expect(new Set(cases.map(totalOf)).size).toBe(cases.length);
  });
});
