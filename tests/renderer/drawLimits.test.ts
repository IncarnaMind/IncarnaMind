import { expect, test } from "vitest";
import { blockCount } from "../../src/renderer/src/viewer/drawLimits";
import { parseMarkdown } from "../../src/renderer/src/viewer/markdown";

test("the blocks inside quotes, lists and tables count as drawn", () => {
  const count = (text: string) => blockCount(parseMarkdown(text));
  expect(count("One.\n\nTwo.")).toBe(2);
  expect(count("> One.\n>\n> Two.")).toBe(3);
  expect(count("| A | B |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |")).toBeGreaterThanOrEqual(3);
  const items = 50;
  expect(count("- item\n".repeat(items))).toBeGreaterThanOrEqual(items);
});
