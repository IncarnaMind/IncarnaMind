/** The lists a workbook's cells are chosen from (Excel's data validation), for its check (#5137). */
import type { CellList } from "../../../shared/cellLists";
import { parseCellRef } from "../../../shared/units";
import type { Workbook } from "./grid";
import { OfficePackage } from "./officePackage";
import { MAX_STREAMED_BYTES, readWorkbook } from "./xlsx";
import { child, descendants, parseXml, streamElements, textOf } from "./xml";
import { openPackage } from "./zip";

/** A longer list, of countries or products, isn't one an answer is told to be chosen from. */
const MOST_VALUES = 20;
const LONGEST_VALUE = 60;

const REFERENCE = /^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?([^!:]+)(?::([^!:]+))?$/u;

/** The words of the cells a list's formula names; none for one that is worked out. */
function valuesAt(formula: string, sheet: string, book: Workbook): string[] {
  const name = book.facts?.names?.find(
    (each) =>
      each.name.toUpperCase() === formula.toUpperCase() &&
      (each.sheet === null || each.sheet === sheet),
  );
  const [, quoted, plain, first = "", last = first] =
    REFERENCE.exec((name?.refersTo ?? formula).replace(/^=/u, "").trim()) ?? [];
  const [from, to] = [parseCellRef(first), parseCellRef(last)];
  const named = (quoted?.replaceAll("''", "'") ?? plain ?? sheet).toUpperCase();
  const source = book.sheets.find((each) => each.name.toUpperCase() === named);
  if (!from || !to || !source) return [];
  return source.cells
    .filter(
      ({ row, column }) =>
        row >= from.row && row <= to.row && column >= from.column && column <= to.column,
    )
    .map(({ value }) => value);
}

export async function cellLists(bytes: Uint8Array): Promise<CellList[]> {
  const pkg = new OfficePackage(openPackage(bytes));
  const workbookPart = await pkg.mainPart("xl/workbook.xml");
  const parts = await pkg.internalRelationships(workbookPart);
  const workbook = parseXml((await pkg.zip.readText(workbookPart)) ?? "");
  const found: { sheet: string; cells: string; formula: string }[] = [];
  for (const { attrs } of descendants(workbook, "sheet")) {
    const part = parts.get(attrs["r:id"] ?? "")?.target;
    if (!part || !pkg.zip.has(part)) continue;
    const rules = streamElements(
      pkg.zip.textChunks(part, MAX_STREAMED_BYTES),
      ["dataValidation"],
      /* lastMayBeCut */ true,
    );
    for await (const rule of rules) {
      const inside = (name: string) => {
        const element = child(rule, name);
        return element ? textOf(element).trim() : "";
      };
      // Excel writes a list on another sheet as an extension, with its cells in an element.
      const cells = rule.attrs.sqref ?? inside("sqref");
      if (rule.attrs.type === "list" && cells !== "")
        found.push({ sheet: attrs.name ?? "", cells, formula: inside("formula1") });
    }
  }
  const typedIn = (formula: string) => /^"(.*)"$/su.exec(formula)?.[1]?.replaceAll('""', '"');
  const book = found.some(({ formula }) => typedIn(formula) === undefined)
    ? await readWorkbook(bytes, undefined, undefined, true)
    : null;
  return found.flatMap(({ sheet, cells, formula }) => {
    const all = typedIn(formula)?.split(",") ?? (book ? valuesAt(formula, sheet, book) : []);
    const values = [...new Set(all.map((value) => value.trim()).filter(Boolean))];
    return values.length > 1 &&
      values.length <= MOST_VALUES &&
      values.every((value) => value.length <= LONGEST_VALUE)
      ? [{ sheet, cells, values }]
      : [];
  });
}
