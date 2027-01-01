import { expect, test } from "vitest";
import { trend } from "../../e2e/stress/longDayMeasure";

test("a short measurement is not called a trend, and a fluctuating cache is not called a leak", () => {
  expect(trend([1, 2])).toBe("too-few");
  expect(trend([1, 2, 3, 4])).toBe("rising");
  expect(trend([4, 4, 4])).toBe("level");
  expect(trend([1, 2, 4, 4, 4])).toBe("level");
  expect(trend([4, 5, 4, 5])).toBe("varies");
});
