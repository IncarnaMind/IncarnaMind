import { expect, test } from "vitest";
import { MIN_PARAGRAPH_CHARACTERS } from "../../src/shared/suggestionLimits";

test("a suggestion requires at least 40 paragraph characters", () => {
  expect(MIN_PARAGRAPH_CHARACTERS).toBe(40);
});
