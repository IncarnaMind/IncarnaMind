import { expect, test } from "vitest";
import { workbookToWholeTable } from "../../src/core/analysis/wholeFile";
import { gridUnits, type Sheet } from "../../src/core/documents/formats/grid";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { xlsxOf } from "../helpers/office";

const bytes = xlsxOf([
  { name: "Visible", rows: [["Region"], ["North"]] },
  { name: "Q3 raw", state: "hidden", rows: [["Secret"], ["1"]] },
  { name: "Q4 raw", state: "veryHidden", rows: [["Secret"], ["2"]] },
]);

const unmarked = (sheets: readonly Sheet[]): Sheet[] =>
  sheets.map(({ hidden: _, ...sheet }) => sheet);

// protects=a sheet read because the User asked for hidden sheets says it is hidden in the workbook, for the viewer's tab (#2338); fails_when=a hidden or very hidden sheet isn't marked, or a visible one is; no_claim=how the tab shows it.
test("a workbook read with its hidden sheets marks them hidden, and only them", async () => {
  const { workbook } = await extractXlsx(bytes, true);
  expect(workbook.sheets.map((sheet) => [sheet.name, sheet.hidden])).toEqual([
    ["Visible", undefined],
    ["Q3 raw", true],
    ["Q4 raw", true],
  ]);
  const { workbook: visible } = await extractXlsx(bytes, false);
  expect(visible.sheets.map((sheet) => [sheet.name, sheet.hidden])).toEqual([
    ["Visible", undefined],
  ]);
});

// protects=the mark changes nothing a workbook gives out: its Units, so its stored pages and Passages, and its whole tables are the same with and without it (#2338); fails_when=the mark reaches the text, a Unit or a whole table; no_claim=none beyond protects.
test("the hidden mark leaves the text, the Units and the whole tables as they are", async () => {
  const { units, workbook } = await extractXlsx(bytes, true);
  expect(units.some((unit) => unit.label?.sheet === "Q3 raw")).toBe(true);
  expect(gridUnits(unmarked(workbook.sheets), true, 1, workbook.facts)).toEqual(units);
  expect(workbookToWholeTable({ ...workbook, sheets: unmarked(workbook.sheets) }, true)).toEqual(
    workbookToWholeTable(workbook, true),
  );
});
