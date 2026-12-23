import { parseCellRef } from "../../../shared/units";
import { extractXlsx } from "../../documents/formats/xlsx";
import type { XmlElement } from "../../documents/formats/xml";
import { child, descendants, elements, local, textOf } from "../../documents/formats/xml";
import { workbookModel } from "../../workbooks/model";
import { cellName } from "../../workbooks/parse";
import {
  placeKey,
  placeOf,
  recalculate,
  untrustedOf,
  WorkbookEngine,
} from "../../workbooks/recalculate";
import { PackagePartError } from "../packagePatch/package";
import { endOf, type Splice, startOf } from "../packagePatch/text";
import type { Deck } from "./deck";
import { formulaCells, Workbook } from "./workbook";

/** Numbers by cell, by sheet. */
type SheetNumbers = ReadonlyMap<string, ReadonlyMap<string, number>>;

/**
 * What the formulas of a chart's workbook that read the changed cells give now, such as a total
 * the chart draws beside its parts; null for one that can't be worked out here.
 */
async function workedAgain(
  bytes: Uint8Array,
  changed: SheetNumbers,
): Promise<Map<string, Map<string, number | null>>> {
  const worked = new Map<string, Map<string, number | null>>();
  const model = workbookModel("", "", (await extractXlsx(bytes, true)).units);
  if (!model) return worked;
  const changes = new Map<number, number>();
  for (const [name, cells] of changed) {
    const sheet = model.byName.get(name.toUpperCase());
    for (const [ref, value] of cells) {
      const at = parseCellRef(ref);
      if (sheet && at) changes.set(placeKey(sheet, at.row, at.column), value);
    }
  }
  const engine = new WorkbookEngine(model);
  const formulas = model.sheets.flatMap((sheet) =>
    [...sheet.cells.values()]
      .filter((cell) => cell.formula !== null)
      .map((cell) => placeKey(sheet, cell.row, cell.column)),
  );
  const before = await recalculate(engine, formulas);
  const after = await recalculate(engine, formulas, { changes, untrusted: untrustedOf(before) });
  const moved = new Set(changes.keys());
  // Precedents come first, so one pass finds every formula the change reaches.
  for (const key of before.order) {
    const reached = engine.analysis(key).reads.some((read) => {
      const sheet = engine.sheetNamed(read.sheet);
      return [...moved].some((each) => {
        const place = placeOf(model, each);
        return (
          place.sheet === sheet &&
          place.row >= read.range.top &&
          place.row <= read.range.bottom &&
          place.column >= read.range.left &&
          place.column <= read.range.right
        );
      });
    });
    if (!reached) continue;
    moved.add(key);
    const { sheet, row, column } = placeOf(model, key);
    const result = after.results.get(key);
    const known = result && result.dependsOn.length === 0 && typeof result.value === "number";
    const cells = worked.get(sheet.name) ?? new Map<string, number | null>();
    cells.set(cellName(row, column), known ? (result.value as number) : null);
    worked.set(sheet.name, cells);
  }
  return worked;
}

/** A chart part, and the workbook its data is in. */
interface ChartPlace {
  chartPart: string;
  root: XmlElement;
  embedded: string;
}

/**
 * Writes numbers into the cells of a chart's workbook, and brings the formulas that read them to
 * what they give now. The splices bring what the chart draws from those formulas with them: without
 * this a corrected column stands beside its old total. A chart that draws one that can't be worked
 * out here is refused; one it doesn't draw is left to Excel.
 */
export async function writeCells(
  deck: Deck,
  { chartPart, root, embedded }: ChartPlace,
  bytes: Uint8Array,
  changed: SheetNumbers,
): Promise<Splice[]> {
  const workbook = Workbook.open(bytes);
  for (const [sheet, cells] of changed) await workbook.writeNumbers(sheet, cells);
  const worked = await workedAgain(bytes, changed);
  // Excel's sheet names are one whatever their capitals.
  const drawn = new Map([...worked].map(([sheet, cells]) => [sheet.toUpperCase(), cells]));
  const splices: Splice[] = [];
  for (const reference of descendants(root, "c:numRef")) {
    const cache = child(reference, "c:numCache");
    const formula = child(reference, "c:f");
    if (worked.size === 0 || !cache || !formula) continue;
    const { sheet, cells } = formulaCells(textOf(formula).trim());
    for (const point of elements(cache).filter((each) => local(each.name) === "pt")) {
      const ref = cells[Number(point.attrs.idx)] ?? "";
      const value = drawn.get(sheet.toUpperCase())?.get(ref);
      const shown = child(point, "c:v");
      if (value === undefined || !shown) continue;
      if (value === null) {
        throw new PackagePartError(
          chartPart,
          `draws ${sheet}!${ref}, a formula over the changed values that can't be worked out here. Change it in PowerPoint.`,
        );
      }
      splices.push({ from: startOf(shown), to: endOf(shown), text: `<c:v>${value}</c:v>` });
    }
  }
  for (const [sheet, cells] of worked) await workbook.writeResults(sheet, cells);
  deck.pkg.set(embedded, await workbook.save());
  return splices;
}
