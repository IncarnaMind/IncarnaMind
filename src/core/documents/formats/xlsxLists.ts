/** The lists a workbook's cells are chosen from (Excel's data validation), for its check (#5137). */
import type { CellList } from "../../../shared/cellLists";
import { parseCellRef } from "../../../shared/units";
import type { Workbook } from "./grid";
import { OfficePackage } from "./officePackage";
import { MAX_STREAMED_BYTES, readWorkbook } from "./xlsx";
import { definedNames } from "./xlsxNames";
import { child, descendants, parseXml, streamElements, textOf } from "./xml";
import { openPackage } from "./zip";

/** A longer list, of countries or products, isn't one an answer is told to be chosen from. */
const MOST_VALUES = 20;
const LONGEST_VALUE = 60;

type CellAddress = NonNullable<ReturnType<typeof parseCellRef>>;
type Names = ReturnType<typeof definedNames>;

const REFERENCE = /^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?([^!:]+)(?::([^!:]+))?$/u;

interface NamedCells {
  sheet: string;
  from: CellAddress;
  to: CellAddress;
}

/** The cells a list's formula names; null for one that is worked out. */
function cellsNamed(formula: string, sheet: string, names: Names): NamedCells | null {
  const called = names.filter((each) => each.name.toUpperCase() === formula.toUpperCase());
  const name =
    called.find((each) => each.sheet === sheet) ?? called.find((each) => each.sheet === null);
  const [, quoted, plain, first = "", last = first] =
    REFERENCE.exec((name?.refersTo ?? formula).replace(/^=/u, "").trim()) ?? [];
  const [from, to] = [parseCellRef(first), parseCellRef(last)];
  const named = (quoted?.replaceAll("''", "'") ?? plain ?? sheet).toUpperCase();
  return from && to && { sheet: named, from, to };
}

const valuesIn = ({ sheet, from, to }: NamedCells, book: Workbook): string[] =>
  (book.sheets.find((each) => each.name.toUpperCase() === sheet)?.cells ?? [])
    .filter(
      ({ row, column }) =>
        row >= from.row && row <= to.row && column >= from.column && column <= to.column,
    )
    .map(({ value }) => value);

export async function cellLists(bytes: Uint8Array): Promise<CellList[]> {
  const pkg = new OfficePackage(openPackage(bytes));
  const workbookPart = await pkg.mainPart("xl/workbook.xml");
  const parts = await pkg.internalRelationships(workbookPart);
  const workbook = parseXml((await pkg.zip.readText(workbookPart)) ?? "");
  const sheets = descendants(workbook, "sheet");
  const found: { sheet: string; cells: string; formula: string }[] = [];
  for (const { attrs } of sheets) {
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
      // Excel keeps other words after a warning, so such a list isn't all the cell takes.
      const warnsOnly = ["warning", "information"].includes(rule.attrs.errorStyle ?? "");
      if (rule.attrs.type === "list" && cells !== "" && !warnsOnly)
        found.push({ sheet: attrs.name ?? "", cells, formula: inside("formula1") });
    }
  }
  const typedIn = (formula: string) => /^"(.*)"$/su.exec(formula)?.[1]?.replaceAll('""', '"');
  const names = definedNames(workbook, sheets);
  const lists = found.map((each) => {
    const typed = typedIn(each.formula)?.split(",");
    return { ...each, typed, named: typed ? null : cellsNamed(each.formula, each.sheet, names) };
  });
  const named = new Set(lists.flatMap((each) => each.named?.sheet ?? []));
  const book = named.size > 0 ? await readWorkbook(bytes, undefined, undefined, true, named) : null;
  return lists.flatMap(({ sheet, cells, typed, named }) => {
    const all = typed ?? (named && book ? valuesIn(named, book) : []);
    const values = [...new Set(all.map((value) => value.trim()).filter(Boolean))];
    return values.length > 1 &&
      values.length <= MOST_VALUES &&
      values.every((value) => value.length <= LONGEST_VALUE)
      ? [{ sheet, cells, values }]
      : [];
  });
}
