import { expect, test } from "vitest";
import { gridOfTable } from "../../src/shared/charts";
import { dashGivesNoFigure } from "../../src/shared/dashCells";

const cell = (text: string, type = "tableCell") => ({
  type,
  content: [{ type: "paragraph", ...(text !== "" && { content: [{ type: "text", text }] }) }],
});
/** A column under its heading, after a column of names. */
const columnOf = (texts: readonly string[], above: readonly string[] = []) =>
  gridOfTable({
    type: "table",
    content: [
      ...above.map((text) => ({ type: "tableRow", content: [cell(""), cell(text)] })),
      { type: "tableRow", content: [cell("Item", "tableHeader"), cell("Held", "tableHeader")] },
      ...texts.map((text) => ({ type: "tableRow", content: [cell("Rent"), cell(text)] })),
    ],
  });
const saysNothing = (texts: readonly string[], above: readonly string[] = []) => {
  const at = texts.indexOf("—");
  return dashGivesNoFigure(columnOf(texts, above), above.length + 1 + at, 1);
};

// protects=a dash is left out of a check only where its column holds nothing but figures and dashes (#1741); fails_when=a dash beside a tick or a word goes unchecked, or one among figures is asked about
test.each([
  ["1,200", "—", "-", "(300)", "£1.2m", "5%", "¥9", "–", "2021", ""],
  ["—", "—"],
  ["—", "−3.2%", "1.2x"],
])("says there is no figure among %j", (...texts) => {
  expect(saysNothing(texts)).toBe(true);
});

test.each([
  ["✓", "—", "✗"],
  ["Yes", "—"],
  ["1,200", "—", "n/a"],
  ["—", "2026-03-01"],
  ["有", "—", "12"],
  ["无", "—"],
  ["Nil", "—", "12"],
])("can say something among %j", (...texts) => {
  expect(saysNothing(texts)).toBe(false);
});

test("a title and a unit over the headings are no words of the column", () => {
  expect(saysNothing(["1,200", "—"], ["Port dues", "单位：万元"])).toBe(true);
});
