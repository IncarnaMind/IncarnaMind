/**
 * A workbook whose string table was cut short inside its last string (#3963): every sheet is still
 * read, and only the cells of that last string read blank, in English and Chinese.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { withParts } from "../helpers/workbookParts";

const FIXTURES = join(import.meta.dirname, "../fixtures");

test.each([
  "formats/Regional Revenue.xlsx",
  "comparisons/Cedar Q3 2026 final.xlsx",
  "comparisons/雪松控股2026年三季度终稿.xlsx",
])("%s with its string table cut inside the last string reads every sheet", async (path) => {
  const bytes = readFileSync(join(FIXTURES, path));
  const whole = await extractXlsx(bytes);
  const cut = await extractXlsx(
    withParts(bytes, {
      "xl/sharedStrings.xml": (xml) => xml.slice(0, xml.lastIndexOf("</si>") - 1),
    }),
  );
  expect(cut.workbook.sheets.map((sheet) => sheet.name)).toEqual(
    whole.workbook.sheets.map((sheet) => sheet.name),
  );
  expect(cut.units.length).toBe(whole.units.length);
  const firstText = whole.units[0]?.text.split("\n")[0] ?? "";
  expect(firstText).not.toBe("");
  expect(cut.units[0]?.text).toContain(firstText.split("\t")[0]);
});
