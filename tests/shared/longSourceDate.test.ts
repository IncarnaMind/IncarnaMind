import { expect, test } from "vitest";
import { formatLongDate } from "../../src/shared/dates";

test("a source date keeps its full month and year in both languages", () => {
  const at = "2026-10-12T15:20:00Z";
  expect(formatLongDate(at, "en", { timeZone: "UTC" })).toBe("12 October 2026");
  expect(formatLongDate(at, "zh-CN", { timeZone: "UTC" })).toBe("2026年10月12日");
  expect(() => formatLongDate("not a date", "en")).toThrow(RangeError);
});
