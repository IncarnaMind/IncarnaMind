import { PackagePartError } from "../../src/core/exports/packagePatch/package";
import { chartSeries, workbookPart } from "../../src/core/exports/pptxPatch/charts";
import type { Deck } from "../../src/core/exports/pptxPatch/deck";
import { formulaCells, Workbook } from "../../src/core/exports/pptxPatch/workbook";

export interface Agreement {
  /** Points compared: each cached point against its cell. */
  points: number;
  /** Points whose cell holds the same number. */
  agreeing: number;
  /** "Sheet1!B3: cache 4.2, workbook 4.0" for each that doesn't. */
  differences: string[];
}

/** Whether the chart's cache and its workbook hold the same numbers. */
export async function chartAgreement(deck: Deck, chartPart: string): Promise<Agreement> {
  const embedded = await workbookPart(deck, chartPart);
  if (!embedded) throw new PackagePartError(chartPart, "has no embedded workbook.");
  const bytes = await deck.pkg.bytes(embedded);
  if (!bytes) throw new PackagePartError(embedded, "is missing.");
  const workbook = Workbook.open(bytes);
  const result: Agreement = { points: 0, agreeing: 0, differences: [] };
  for (const series of await chartSeries(deck, chartPart)) {
    if (!series.formula) continue;
    const { sheet, cells } = formulaCells(series.formula);
    const values = await workbook.read(sheet, cells);
    for (const point of series.points) {
      result.points++;
      const cell = values[point.idx];
      if (typeof cell === "number" && point.value !== null && Math.abs(cell - point.value) < 1e-9) {
        result.agreeing++;
      } else {
        result.differences.push(
          `${sheet}!${cells[point.idx] ?? `#${point.idx}`}: cache ${point.value}, workbook ${cell}`,
        );
      }
    }
  }
  return result;
}
