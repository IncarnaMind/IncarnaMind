import { describe, expect, test } from "vitest";
import { columnLeft, type RunBox } from "../../src/renderer/src/viewer/pageColumn";

const page: RunBox = { left: 100, right: 700, top: 0, bottom: 800 };
const run = (left: number, right: number, line: number): RunBox => ({
  left,
  right,
  top: line * 16,
  bottom: line * 16 + 12,
});
const lines = [1, 2, 3, 4, 5];

describe("the column a PDF's check mark stands at (#4992)", () => {
  const twoColumns = lines.flatMap((line) => [run(140, 385, line), run(410, 655, line)]);

  test("a line in the right column stands at that column", () => {
    expect(columnLeft(run(410, 655, 2), twoColumns, page)).toBe(410);
    expect(columnLeft(run(140, 385, 2), twoColumns, page)).toBeNull();
  });

  test("a sentence that starts within a line, or in an indented one, stands at the column's edge", () => {
    const pieces = [...twoColumns, run(424, 500, 6), run(503, 560, 6), run(562, 655, 6)];
    expect(columnLeft(run(562, 655, 6), pieces, page)).toBe(410);
    expect(columnLeft(run(140 + 200, 385, 2), [...twoColumns, run(340, 385, 2)], page)).toBeNull();
  });

  test("text over the page's whole width stands at the page", () => {
    const whole = lines.flatMap((line) => [run(140, 400, line), run(403, 655, line)]);
    expect(columnLeft(run(403, 655, 3), whole, page)).toBeNull();
  });

  test("a title in the middle of the page stands at the page", () => {
    const titled = [
      run(320, 480, 0),
      run(300, 500, 7),
      ...lines.map((line) => run(140, 655, line)),
    ];
    expect(columnLeft(run(320, 480, 0), titled, page)).toBeNull();
  });
});
