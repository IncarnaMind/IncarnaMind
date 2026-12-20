/**
 * A long chain of formulas with no saved results, the last of them reading a hidden sheet (#3963):
 * a running balance with the newest row on top, and a summary row in front reading the last
 * balance. The workbook is read, each value worked out, and each names the hidden sheet.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { putWorkedValues } from "../../src/core/workbooks/worked";
import type { UnitText } from "../../src/shared/units";
import { withParts } from "../helpers/workbookParts";

const ROWS = 10_000;
const plan = readFileSync(join(import.meta.dirname, "../fixtures/workbooks/plan-no-values.xlsx"));

const cell = (ref: string, inner: string) => `<c r="${ref}"${inner}</c>`;
const number = (ref: string, value: number) => cell(ref, ` t="n"><v>${value}</v>`);
const formula = (ref: string, text: string) => cell(ref, `><f>${text}</f><v />`);

/** Plan's sheet with `rows`, each row's cells given by `cells`. */
function planWith(cells: (row: number) => string[]): Buffer {
  const rows = Array.from({ length: ROWS + 1 }, (_, at) => at + 1)
    .map((row) => `<row r="${row}">${cells(row).join("")}</row>`)
    .join("");
  return withParts(plan, {
    "xl/worksheets/sheet1.xml": (xml) =>
      xml
        .replace(/<sheetData>[\s\S]*<\/sheetData>/, `<sheetData>${rows}</sheetData>`)
        .replace(/<dimension ref="[^"]*"/, `<dimension ref="A1:B${ROWS + 1}"`)
        .replace(/<mergeCells[\s\S]*<\/mergeCells>/, ""),
  });
}

function labelled(units: readonly UnitText[], ref: string) {
  return units.find((unit) => unit.label?.formulas?.[ref] !== undefined)?.label;
}

test.each([
  {
    shape: "a running balance with the newest row on top",
    bytes: planWith((row) =>
      row === 1
        ? [
            cell("A1", ` t="inlineStr"><is><t>Paid</t></is>`),
            cell("B1", ` t="inlineStr"><is><t>Balance</t></is>`),
          ]
        : [
            number(`A${row}`, 1),
            formula(`B${row}`, row === ROWS + 1 ? `A${row}+'Rates'!B2` : `A${row}+B${row + 1}`),
          ],
    ),
    top: "B2",
  },
  {
    shape: "a summary row in front reading the last balance",
    bytes: planWith((row) =>
      row === 1
        ? [cell("A1", ` t="inlineStr"><is><t>Latest</t></is>`), formula("B1", `B${ROWS + 1}`)]
        : [
            number(`A${row}`, 1),
            formula(`B${row}`, row === 2 ? `A2+'Rates'!B2` : `B${row - 1}+A${row}`),
          ],
    ),
    top: "B1",
  },
])("$shape, 10,000 rows long, reads and works out", { timeout: 60_000 }, async ({ bytes, top }) => {
  const { units } = await extractXlsx(bytes);
  const label = labelled(units, top);
  expect(label?.notWorked ?? []).not.toContain(top);
  expect(label?.worked?.[top]).toBe("10000.1");
  expect(label?.workedFrom?.[top]).toEqual(["Rates"]);
});

test("a failure while working the values out leaves the workbook read, its formulas with no value", async () => {
  const { units } = await extractXlsx(plan);
  for (const unit of units)
    if (unit.label)
      unit.label = {
        ...unit.label,
        worked: undefined,
        workedFrom: undefined,
        notWorked: undefined,
      };
  const failed = Object.assign(new Error("The hidden sheet couldn't be read again."), {
    code: "EIO",
  });
  await putWorkedValues(units, { hiddenSheets: ["Rates"] }, () => Promise.reject(failed));
  const label = labelled(units, "D4");
  expect(label?.worked).toBeUndefined();
  expect(label?.notWorked).toEqual(
    expect.arrayContaining(["D4", "B5", "C5", "D5", "B6", "C6", "D6", "B7"]),
  );
});
