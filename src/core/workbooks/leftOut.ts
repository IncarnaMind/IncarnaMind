/**
 * Sums that stop short of a figure beside their range (#4972): `SUM(B2:B4)` under a list whose last
 * figure is in B5. The result is right for the cells it reads, so working it out again says nothing.
 * As Excel's own "formula omits adjacent cells", a figure counts only right at the range's end,
 * between the range and the total; unlike it, also past the end of a range on another sheet or in
 * another column, and never where the workbook itself accounts for the figure.
 */
import { extendedLabelRole } from "../../shared/figureFooting";
import { sameNumber } from "../../shared/formula";
import {
  cellIndex,
  type DefinedName,
  definedName,
  nameFormula,
  type WorkbookCell,
  type WorkbookSheet,
} from "./model";
import { type CellRange, cellName, type FormulaNode } from "./parse";
import { cellsIn, placeKey, type WorkbookEngine } from "./recalculate";
import { DATE_LIKE } from "./values";

/** A total and the figures right beside its range that it doesn't take in. */
export interface LeftOut {
  sheet: WorkbookSheet;
  row: number;
  column: number;
  /** Each figure left out, by its row's heading, or its column's for a sum across. */
  figures: { heading: string; shown: string }[];
  /** The total's row in the file, from its label to the total. */
  quote: string;
  /** How many more totals of the same row or column leave out the same rows or columns. */
  more: number;
}

const FUNCTIONS: ReadonlySet<string> = new Set(["SUM", "AVERAGE", "COUNT", "MIN", "MAX"]);
/** SUBTOTAL's numbers for the same five, with and without the rows hidden by hand. */
const SUBTOTALS: Readonly<Record<number, string>> = {
  1: "AVERAGE",
  2: "COUNT",
  4: "MAX",
  5: "MIN",
  9: "SUM",
  101: "AVERAGE",
  102: "COUNT",
  104: "MAX",
  105: "MIN",
  109: "SUM",
};

/** One line of cells a total reads: a column from `from` to `to`, or a row of them. */
interface Total {
  cell: WorkbookCell;
  /** The total's own sheet, and the one its cells are on. */
  sheet: WorkbookSheet;
  of: WorkbookSheet;
  name: string;
  down: boolean;
  /** The column of a range that runs down, the row of one that runs across. */
  line: number;
  from: number;
  to: number;
}

type Aggregate = { name: string; range: CellRange; sheet: string | null };

/** The one range a formula adds up, counts or compares, rounded or scaled by a number or not. */
function aggregateOf(
  node: FormulaNode,
  named: (node: FormulaNode) => DefinedName | null,
): Aggregate | null {
  if (node.kind === "binary" && (node.operator === "*" || node.operator === "/")) {
    if (node.right.kind === "number") return aggregateOf(node.left, named);
    return node.left.kind === "number" && node.operator === "*"
      ? aggregateOf(node.right, named)
      : null;
  }
  if (node.kind !== "call") return null;
  const name = node.name.toUpperCase();
  const [first, second] = node.args;
  if (/^(?:ROUND|ROUNDUP|ROUNDDOWN|IFERROR)$/.test(name) && first) return aggregateOf(first, named);
  const subtotal = name === "SUBTOTAL" && first?.kind === "number" ? SUBTOTALS[first.value] : null;
  const kind = FUNCTIONS.has(name) ? name : subtotal;
  if (!kind || node.args.length !== (subtotal ? 2 : 1)) return null;
  const read = subtotal ? second : first;
  if (read?.kind === "reference") return { name: kind, range: read.range, sheet: read.sheet };
  if (read?.kind !== "name") return null;
  const defined = named(read);
  if (!defined) return null;
  const target = nameFormula(defined);
  return target.kind === "reference"
    ? { name: kind, range: target.range, sheet: target.sheet ?? defined.sheet }
    : null;
}

const at = (total: Pick<Total, "of" | "down" | "line">, index: number): WorkbookCell | undefined =>
  total.of.cells.get(total.down ? cellIndex(index, total.line) : cellIndex(total.line, index));

const shownOf = (cell: WorkbookCell): string => (cell.worked ?? cell.shown).trim();

/** The one point of an amount, which `DATE_LIKE` would read as a date's: "52000.50", not "3.5.2025". */
const DECIMAL_POINT = /(?<=^[^.]*)\.(?=\d+[^\d.]*$)/;

/** What sort of figure a cell shows, so a rate under a column of amounts isn't one of them; null for no figure. */
function sortOf(cell: WorkbookCell | undefined): string | null {
  if (!cell) return null;
  const shown = shownOf(cell);
  if (typeof cell.saved !== "number" && !(cell.unsaved && /^[-(]?\p{Sc}?[\d,.]+\)?$/u.test(shown)))
    return null;
  if (DATE_LIKE.test(shown.replace(DECIMAL_POINT, ""))) return null;
  if (/[%％]/.test(shown)) return "%";
  return /\p{Sc}/u.exec(shown)?.[0] ?? "";
}

const isYear = (cell: WorkbookCell): boolean => /^(?:19|20)\d\d$/.test(shownOf(cell));
const isWords = (cell: WorkbookCell): boolean =>
  typeof cell.saved === "string" && /\p{L}/u.test(cell.saved);

/** The heading of a figure's row, its first words on the left, or of its column, the nearest above. */
function headingOf(total: Total, index: number): string | null {
  const { of, down, line } = total;
  const before = down
    ? (of.rowCells.get(index) ?? []).filter((cell) => cell.column < line)
    : (of.columnRows.get(index) ?? [])
        .filter((row) => row < line)
        .flatMap((row) => of.cells.get(cellIndex(row, index)) ?? []);
  const heading = down
    ? before.find(isWords)
    : before.findLast((cell) => isWords(cell) || isYear(cell));
  return heading ? shownOf(heading) : null;
}

/** A total's row as its Unit's text has it, from its first words to the total. */
function rowQuote(sheet: WorkbookSheet, { row, column, unit }: WorkbookCell): string {
  const words = (sheet.rowCells.get(row) ?? []).find(
    (cell) => isWords(cell) && cell.column < column,
  );
  const from = Math.max(words?.column ?? column, unit?.label?.column ?? 0);
  const texts: string[] = [];
  for (let each = from; each <= column; each++)
    texts.push(sheet.cells.get(cellIndex(row, each))?.shown ?? "");
  return texts.join("\t").trim();
}

/** A row or column that restates others: a typed total or average, or a part of the one above. */
const RESTATES =
  /^(?:(?:sub|grand|net)?[-\s]?total|sum|average|mean|median|max|min|of\s+which|including|合计|小计|总计|总额|平均|均值|其中)/iu;

/** Whether the total stands on its own range's line, before it. */
const heads = ({ cell, sheet, of, down, line, from }: Total): boolean =>
  sheet === of &&
  (down ? cell.column : cell.row) === line &&
  (down ? cell.row : cell.column) < from;

const holds = (total: Total, index: number): boolean => index >= total.from && index <= total.to;

/** More totals than this of one line are a running series, each reading a cell more than the last. */
const MOST_ON_LINE = 500;

const lineKey = (total: Pick<Total, "of" | "down" | "line">): string =>
  `${total.of.index}|${total.down}|${total.line}`;

function totalsOf(engine: WorkbookEngine): Total[] {
  const { model } = engine;
  const totals: Total[] = [];
  for (const sheet of model.sheets) {
    for (const cell of sheet.cells.values()) {
      if (cell.formula === null) continue;
      const { node } = engine.analysis(placeKey(sheet, cell.row, cell.column));
      const found = aggregateOf(node, (read) =>
        read.kind === "name" ? definedName(model, sheet.name, read.name, read.sheet) : null,
      );
      const of = found && (found.sheet === null ? sheet : engine.sheetNamed(found.sheet));
      if (!found || !of) continue;
      const { top, bottom, left, right } = found.range;
      const down = left === right && bottom > top;
      if (!down && !(top === bottom && right > left)) continue;
      const [line, from, to] = down ? [left, top, bottom] : [top, left, right];
      totals.push({ cell, sheet, of, name: found.name, down, line, from, to });
    }
  }
  return totals;
}

/** The cells formulas read one by one, each with the places of the formulas that do. */
function readersOf(engine: WorkbookEngine): Map<number, Set<number>> {
  const readers = new Map<number, Set<number>>();
  for (const sheet of engine.model.sheets) {
    for (const cell of sheet.cells.values()) {
      if (cell.formula === null) continue;
      const key = placeKey(sheet, cell.row, cell.column);
      for (const { sheet: name, range } of engine.analysis(key).reads) {
        if (range.top !== range.bottom || range.left !== range.right) continue;
        const of = engine.sheetNamed(name);
        if (!of) continue;
        const read = placeKey(of, range.top, range.left);
        readers.set(read, (readers.get(read) ?? new Set()).add(key));
      }
    }
  }
  return readers;
}

/**
 * The figures right after a total's range, or right before it, that it leaves out; none where the
 * workbook accounts for them.
 */
function leftOutOf(
  total: Total,
  onLine: readonly Total[],
  engine: WorkbookEngine,
  readers: ReadonlyMap<number, ReadonlySet<number>>,
  step: 1 | -1,
): { index: number; cell: WorkbookCell }[] {
  const { cell, sheet, of, down, line, from, to } = total;
  const own = down ? cell.row : cell.column;
  const sameLine = sheet === of && (down ? cell.column : cell.row) === line;
  const next = step > 0 ? to + 1 : from - 1;
  if (sortOf(at(total, next)) === null || (sameLine && next === own)) return [];
  const range: CellRange = down
    ? { top: from, bottom: to, left: line, right: line }
    : { top: line, bottom: line, left: from, right: to };
  const taken = cellsIn(of, range);
  const sorts = new Set(taken.map(sortOf).filter((sort) => sort !== null));
  const allYears = taken.every(isYear);
  const headed = taken.some((each) => headingOf(total, down ? each.row : each.column) !== null);
  const totalKey = placeKey(sheet, cell.row, cell.column);

  const accounted = (index: number, figure: WorkbookCell): boolean => {
    const key = placeKey(of, figure.row, figure.column);
    if (figure.formula !== null) {
      const { reads } = engine.analysis(key);
      if (onLine.some((each) => each.cell === figure)) return true;
      if (
        reads.some(
          (read) =>
            engine.sheetNamed(read.sheet) === of &&
            read.range.left <= range.right &&
            read.range.right >= range.left &&
            read.range.top <= range.bottom &&
            read.range.bottom >= range.top,
        )
      )
        return true;
    }
    if (
      onLine.some(
        (each) =>
          each !== total &&
          holds(each, index) &&
          ((sameLine && holds(each, own)) ||
            (each.name === total.name &&
              (each.to < from ||
                each.from > to ||
                (each.sheet === sheet &&
                  (down ? each.cell.column === cell.column : each.cell.row === cell.row))))),
      )
    )
      return true;
    for (const reader of readers.get(key) ?? []) {
      if (readers.get(totalKey)?.has(reader)) return true;
      const reading = engine.cellAt(reader);
      if (
        reading &&
        sheet.cells.get(cellIndex(reading.row, reading.column)) === reading &&
        (reading.column === cell.column || reading.row === cell.row)
      )
        return true;
    }
    return false;
  };

  const run: { index: number; cell: WorkbookCell }[] = [];
  for (let index = next; ; index += step) {
    if (sameLine && index === own) return run;
    const figure = at(total, index);
    const sort = sortOf(figure);
    if (!figure) return run;
    if (sort === null) return [];
    const row = down ? index : line;
    const heading = headingOf(total, index);
    if (
      !sorts.has(sort) ||
      of.setAside.has(row) ||
      (isYear(figure) && !allYears) ||
      (heading === null && headed) ||
      (heading !== null && (RESTATES.test(heading) || extendedLabelRole(heading) !== "detail")) ||
      (typeof figure.saved === "number" &&
        ((total.name === "SUM" && figure.saved === 0) ||
          (figure.formula === null &&
            typeof cell.saved === "number" &&
            sameNumber(figure.saved, cell.saved)))) ||
      accounted(index, figure)
    )
      return [];
    run.push({ index, cell: figure });
    // As long as the range itself, what follows is a list of its own: a year to date, a top three.
    if (run.length > to - from) return [];
  }
}

/** Each total of the workbook that leaves out figures right beside its range, those of one row or column together. */
export function leftOutOfTotals(engine: WorkbookEngine): LeftOut[] {
  const totals = totalsOf(engine);
  if (totals.length === 0) return [];
  const byLine = Map.groupBy(totals, lineKey);
  const readers = readersOf(engine);
  const found = new Map<string, LeftOut>();
  for (const total of totals) {
    const onLine = byLine.get(lineKey(total)) ?? [];
    if (onLine.length > MOST_ON_LINE) continue;
    const after = leftOutOf(total, onLine, engine, readers, 1);
    // The figure before a range is a heading, an opening balance or another list's more often than
    // not, so it counts only between a list and the total that heads it.
    const left =
      after.length > 0 || !heads(total) ? after : leftOutOf(total, onLine, engine, readers, -1);
    if (left.length === 0) continue;
    const { cell, sheet, of, down } = total;
    const key = [
      sheet.index,
      of.index,
      down,
      down ? cell.row : cell.column,
      ...left.map(({ index }) => index),
    ].join("|");
    const known = found.get(key);
    if (known) {
      known.more++;
      continue;
    }
    const away = of === sheet ? "" : `${of.name} · `;
    found.set(key, {
      sheet,
      row: cell.row,
      column: cell.column,
      figures: left.map(({ index, cell: figure }) => ({
        heading: `${away}${headingOf(total, index) ?? cellName(figure.row, figure.column)}`,
        shown: shownOf(figure),
      })),
      quote: rowQuote(sheet, cell),
      more: 0,
    });
  }
  return [...found.values()];
}
