import type { AnalysisCell } from "../../shared/analysis";
import {
  cellNumber,
  columnName,
  headingRows,
  parseCellRef,
  repeatsMerged,
  type UnitText,
} from "../../shared/units";
import { isWorkbookTextFigure } from "../../shared/workbookTable";
import { NO_SAVED_VALUE } from "../answers/workedCells";
import { MAX_CELLS, MAX_ROWS } from "../documents/formats/grid";
import { headerRow } from "../documents/formats/sheetHeadings";
import { readNumbers } from "./columnNumbers";

/** Rows and columns of a sheet, from 1 and 0 as A1 references count them; null ends: to the sheet's last. */
export interface RangeBounds {
  firstRow: number;
  lastRow: number | null;
  firstColumn: number;
  lastColumn: number | null;
}

export type ParsedRange =
  | { ok: true; sheet: string | null; bounds: RangeBounds }
  | { ok: false; problem: string };

export const WHOLE: RangeBounds = { firstRow: 1, lastRow: null, firstColumn: 0, lastColumn: null };

/**
 * A range as the model writes it: "A1:F1240", "'Q3 2025'!B2:D40", "rows
 * 1–1,240" or "1-1240"; nothing, the whole sheet.
 */
export function parseRange(written: string | undefined): ParsedRange {
  const text = (written ?? "").trim();
  if (text === "") return { ok: true, sheet: null, bounds: WHOLE };
  const named = /^(?:'((?:[^']|'')+)'|([^!'\s][^!]*))!(.+)$/.exec(text);
  const sheet = named ? (named[1]?.replaceAll("''", "'") ?? named[2]?.trim() ?? null) : null;
  const rest = (named?.[3] ?? text).trim();
  const rows = /^(?:rows?\s*)?(\d[\d,]*)\s*(?:[-–—~～]|to|至|到)\s*(\d[\d,]*)$/iu.exec(rest);
  if (rows) {
    const from = Number((rows[1] ?? "").replaceAll(",", ""));
    const to = Number((rows[2] ?? "").replaceAll(",", ""));
    if (from < 1 || to < from)
      return { ok: false, problem: `rows ${rest} run backwards or start before row 1` };
    return { ok: true, sheet, bounds: { ...WHOLE, firstRow: from, lastRow: to } };
  }
  const [start, end] = rest.split(":").map((part) => part.trim());
  const from = start ? parseCellRef(start) : null;
  const to = end ? parseCellRef(end) : null;
  if (!from || (end !== undefined && !to)) {
    return {
      ok: false,
      problem: `"${written}" is not a range: give one like "A1:F1240" or "rows 1-1240"`,
    };
  }
  const last = to ?? from;
  if (last.row < from.row || last.column < from.column) {
    return { ok: false, problem: `${rest} runs backwards: give its top-left cell first` };
  }
  return {
    ok: true,
    sheet,
    bounds: {
      firstRow: from.row,
      lastRow: last.row,
      firstColumn: from.column,
      lastColumn: last.column,
    },
  };
}

const PLAIN_NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/**
 * A workbook's number cell as its file stores it; any other cell's text as shown, which
 * `readNumbers` reads by its column. A workbook saves the text of a text cell that reads as a
 * number, so only a number cell shows a number plainly without it.
 */
function cellOf(shown: string, label: UnitText["label"], ref: string): AnalysisCell {
  const stored = cellNumber(label, ref);
  if (stored !== null) return stored;
  if (shown === "") return null;
  const workbook = label?.sheet !== undefined;
  if (workbook && typeof label?.saved?.[ref] !== "string" && PLAIN_NUMBER.test(shown)) {
    return Number(shown);
  }
  return shown;
}

/** A sheet's row as its Unit shows it: its cells' text from its first column, and that Unit's label. */
export interface ShownRow {
  first: number;
  shown: string[];
  label: UnitText["label"];
}

/** Each row of a sheet (or of a CSV, `sheet` null) as its Units show it, by its number. */
export function shownSheetRows(
  units: readonly UnitText[],
  sheet: string | null,
): Map<number, ShownRow> {
  const rows = new Map<number, ShownRow>();
  for (const unit of units) {
    if (unit.kind !== "rows" || (unit.label?.sheet ?? null) !== sheet) continue;
    const numbers = unit.label?.rows ?? [];
    const first = unit.label?.column ?? 0;
    unit.text.split("\n").forEach((line, index) => {
      const row = numbers[index];
      if (row === undefined || rows.has(row) || repeatsMerged(unit.label, index)) return;
      rows.set(row, { first, shown: line.split("\t"), label: unit.label });
    });
  }
  return rows;
}

const notWorkedSets = new WeakMap<object, ReadonlySet<string>>();
const notWorkedIn = (label: NonNullable<UnitText["label"]>): ReadonlySet<string> => {
  let set = notWorkedSets.get(label);
  if (!set) {
    set = new Set(label.notWorked ?? []);
    notWorkedSets.set(label, set);
  }
  return set;
};

/**
 * What a formula the file saved no result for worked out to (#3963): its number where it is one,
 * as a stored cell gives its own; otherwise its text, never read as a number. One that couldn't
 * be worked out says so, so a figure over it isn't taken for one over an empty cell.
 */
function workedCell(label: UnitText["label"], ref: string): AnalysisCell {
  const number = label?.workedNumbers?.[ref];
  if (number !== undefined) return number;
  if (label && notWorkedIn(label).has(ref)) return NO_SAVED_VALUE;
  const text = label?.worked?.[ref];
  return text === undefined || text === "" ? null : text;
}

/**
 * The row that names the columns over `row` of a sheet: the one its Unit says heads its table; for
 * a Unit read before it did, a CSV's first row or a workbook sheet's header row.
 */
export function headerRowFor(
  units: readonly UnitText[],
  sheet: string | null,
  row: number,
  rows: ReadonlyMap<number, readonly AnalysisCell[]>,
): number | null {
  const own = units.find(
    ({ kind, label }) =>
      kind === "rows" &&
      (label?.sheet ?? null) === sheet &&
      (label?.from ?? 0) <= row &&
      row <= (label?.to ?? 0),
  );
  const heading = headingRows(own?.label).at(-1);
  if (heading !== undefined) return heading;
  if (sheet === null)
    return rows.size === 0 ? null : [...rows.keys()].reduce((a, b) => Math.min(a, b));
  return headerRow(
    new Map(
      [...rows].map(([number, cells]) => [
        number,
        cells.map((value, column) => ({
          row: number,
          column,
          value: value === null ? "" : String(value),
          numeric: typeof value === "number",
        })),
      ]),
    ),
  );
}

/** Each row of a sheet (or of a CSV, `sheet` null) in a Document version's Units, by its number, cells from column A. */
export function sheetRows(
  units: readonly UnitText[],
  sheet: string | null,
): Map<number, AnalysisCell[]> {
  const rows = new Map<number, AnalysisCell[]>();
  for (const [row, { first, shown, label }] of shownSheetRows(units, sheet)) {
    const cells: AnalysisCell[] = new Array<AnalysisCell>(first).fill(null);
    shown.forEach((text, offset) => {
      const ref = `${columnName(first + offset)}${row}`;
      cells.push(cellOf(text, label, ref) ?? workedCell(label, ref));
    });
    rows.set(row, cells);
  }
  // A formula with no saved result holds nothing stored, so its row or column may be in no line.
  for (const unit of units) {
    if (unit.kind !== "rows" || (unit.label?.sheet ?? null) !== sheet) continue;
    for (const ref of [
      ...Object.keys(unit.label?.worked ?? {}),
      ...(unit.label?.notWorked ?? []),
    ]) {
      const at = parseCellRef(ref);
      if (!at) continue;
      const value = workedCell(unit.label, ref);
      if (value === null) continue;
      const cells = rows.get(at.row) ?? [];
      if ((cells[at.column] ?? null) !== null) continue;
      while (cells.length < at.column) cells.push(null);
      cells[at.column] = value;
      rows.set(at.row, cells);
    }
  }
  return rows;
}

/** The sheets a Document version's rows hold, in order: one null for a CSV's. */
export function sheetsOf(units: readonly UnitText[]): (string | null)[] {
  const found: (string | null)[] = [];
  for (const unit of units) {
    if (unit.kind !== "rows") continue;
    const sheet = unit.label?.sheet ?? null;
    if (!found.includes(sheet)) found.push(sheet);
  }
  return found;
}

export interface ReadRange {
  headingRow: number;
  /** Each column's heading, from the range's first row; its letter where that row is empty. */
  columns: string[];
  rows: AnalysisCell[][];
  /** The sheet's number of each row: an empty row of the sheet isn't one of them. */
  rowNumbers: number[];
  /** As read, in A1 terms: "A1:F1240". */
  range: string;
  /** How many rows the range has under its headings: more than `rows` when it was cut. */
  rowCount: number;
  /**
   * Only part of it was read: it has more rows or cells than an Analysis
   * reads, or it runs to the end of a sheet that was itself cut when its
   * Document was read, at the same limits.
   */
  cut: boolean;
}

const isWhole = (bounds: RangeBounds) =>
  bounds.firstRow === WHOLE.firstRow &&
  bounds.lastRow === null &&
  bounds.firstColumn === WHOLE.firstColumn &&
  bounds.lastColumn === null;

const filledIn = (row: readonly AnalysisCell[] | undefined) =>
  (row ?? []).flatMap((cell, column) => (cell === null || cell === "" ? [] : [{ cell, column }]));

const YEAR = /^(?:19|20)\d\d$/;
const yearOf = (cell: AnalysisCell): number | null =>
  (typeof cell === "number" || typeof cell === "string") && YEAR.test(String(cell).trim())
    ? Number(String(cell).trim())
    : null;
const isFigure = (cell: AnalysisCell) =>
  typeof cell === "number" || (typeof cell === "string" && isWorkbookTextFigure(cell));

/** Two or more headings: words, or words and years in order ("Region, 2024, 2025"). */
function readsAsHeadings(row: readonly AnalysisCell[] | undefined): boolean {
  const cells = filledIn(row);
  const years = cells.map(({ cell }) => yearOf(cell)).filter((year) => year !== null);
  return (
    cells.length >= 2 &&
    cells.every(({ cell }) => yearOf(cell) !== null || !isFigure(cell)) &&
    years.length !== 1 &&
    years.every((year, at) => at === 0 || year > (years[at - 1] ?? year))
  );
}

/**
 * How many rows open a whole sheet as its titles: each one cell of words in the first column the
 * sheet uses, over a row that reads as headings with figures under them. Where that isn't clear,
 * none: an odd heading can be seen, a row taken for a title is lost (#3963).
 */
function titleRows(
  rows: ReadonlyMap<number, readonly AnalysisCell[]>,
  numbers: readonly number[],
): number {
  const at = (index: number) => rows.get(numbers[index] ?? 0);
  const firstColumn = numbers.reduce(
    (least, row) => Math.min(least, filledIn(rows.get(row))[0]?.column ?? least),
    Number.POSITIVE_INFINITY,
  );
  let count = 0;
  for (; count < numbers.length - 1; count++) {
    const cells = filledIn(at(count));
    const only = cells.length === 1 ? cells[0] : undefined;
    if (!only || only.column !== firstColumn || isFigure(only.cell) || yearOf(only.cell) !== null)
      break;
  }
  const headings = at(count);
  if (count === 0 || !readsAsHeadings(headings)) return 0;
  const headed = new Set(filledIn(headings).map(({ column }) => column));
  headed.delete(firstColumn);
  const figuresUnder = numbers
    .slice(count + 1)
    .some((row) =>
      filledIn(rows.get(row)).some(({ cell, column }) => headed.has(column) && isFigure(cell)),
    );
  return figuresUnder ? count : 0;
}

/**
 * The range of a sheet's rows, its first row the headings; null when it holds none. When
 * `skipTitles` is set (for a workbook sheet, never a CSV), a whole sheet's headings are the first
 * row under its titles.
 */
export function readRange(
  rows: ReadonlyMap<number, readonly AnalysisCell[]>,
  bounds: RangeBounds,
  limits = { rows: MAX_ROWS, cells: MAX_CELLS },
  sourceCut?: boolean,
  skipTitles = false,
): ReadRange | null {
  const numbers = [...rows.keys()]
    .filter((row) => row >= bounds.firstRow && (bounds.lastRow === null || row <= bounds.lastRow))
    .sort((a, b) => a - b);
  if (isWhole(bounds) && skipTitles) numbers.splice(0, titleRows(rows, numbers));
  const [headingRow, ...dataRows] = numbers;
  if (headingRow === undefined) return null;
  const widest = numbers.reduce((most, row) => Math.max(most, rows.get(row)?.length ?? 0), 0);
  const lastColumn = Math.min(bounds.lastColumn ?? widest - 1, widest - 1);
  if (lastColumn < bounds.firstColumn) return null;
  const width = lastColumn - bounds.firstColumn + 1;
  const slice = (row: number) =>
    Array.from(
      { length: width },
      (_, offset) => rows.get(row)?.[bounds.firstColumn + offset] ?? null,
    );
  const named = slice(headingRow).map((cell, offset) =>
    cell === null || cell === "" ? columnName(bounds.firstColumn + offset) : String(cell),
  );
  // Two columns under one heading name (a merged heading with no sub-heading) get a suffix, so
  // the model can name either one and no figure silently takes the first (#448).
  const seen = new Map<string, number>();
  const columns = named.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name} (${count})`;
  });
  const kept = Math.min(dataRows.length, limits.rows, Math.floor(limits.cells / width));
  const read = dataRows.slice(0, kept);
  let lastStored = 0;
  for (const row of rows.keys()) lastStored = Math.max(lastStored, row);
  const cells = [...rows.values()].reduce(
    (sum, row) => sum + row.filter((cell) => cell !== null).length,
    0,
  );
  const sheetCut =
    sourceCut !== undefined ? sourceCut : rows.size > limits.rows || cells > limits.cells;
  const toTheEnd = bounds.lastRow === null || bounds.lastRow > lastStored;
  const lastRead = read.at(-1) ?? headingRow;
  return {
    headingRow,
    columns,
    rows: readNumbers(read.map(slice)),
    rowNumbers: read,
    range: `${columnName(bounds.firstColumn)}${headingRow}:${columnName(lastColumn)}${lastRead}`,
    rowCount: dataRows.length,
    cut: read.length < dataRows.length || (sheetCut && toTheEnd),
  };
}
