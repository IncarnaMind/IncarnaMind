import { expect, test } from "vitest";
import { cellChange, changedCells } from "../../src/shared/rowChange";

// protects=a row's change goes into the one cell it is of, and into none where that isn't certain; fails_when=a question's own words are changed for its answer's, or one of two equal cells is picked
test.each([
  [["17", "Is lone working permitted? Yes or No", "Yes"], "Yes", 2],
  [["17", "是否允许单独作业？", "是"], "是", 2],
  [["24", "Hours of notice", "24"], "24", 2],
  [["Public liability", "£10m, any one claim"], "£10m", 1],
  [["Ferry A", "120"], "Ferry A", 0],
  [["", "Ferry A", "120"], "Ferry A", 1],
  [["Berth", "Yes", "Yes"], "Yes", null],
  [["Notice", "5 working days in 5 years"], "5", null],
  [["Berth", "open", "opens late"], "ope", null],
  [["Berth", "open"], "Answer: open", null],
  [["Berth", "open"], " ", null],
])("in %j, %j is in cell %j", (cells, replace, at) => {
  expect(cellChange(cells, { replace, with: "x" })?.at ?? null).toBe(at);
});

test("only that cell's words change", () => {
  const cells = ["17", "是否允许单独作业？", " 是 "];
  expect(changedCells(cells, { replace: "是", with: "否" })).toEqual([cells[0], cells[1], "否"]);
});
