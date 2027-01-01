/**
 * What names a sheet's rows and columns: the rows that head each of its tables, and the merged
 * cells beside its rows, so each part of a long sheet can repeat its own (./grid). Pure.
 */
import { parseCellRef } from "../../../shared/units";
import { withoutFootnoteMark } from "../tableCells";
import { type Cell, looksLikeFigure } from "./grid";

/** A value a half-filled sheet leaves where a figure would be: N/A, a dash, or a formula's error. */
const MISSING = /^(?:#?n\/a|#[a-z]+(?:\/0)?[!?]|[-–—]+)$/i;

const isMissing = (cell: Pick<Cell, "value">): boolean => {
  const value = cell.value.trim();
  return value === "" || MISSING.test(value);
};

const isFigure = (cell: Pick<Cell, "value" | "numeric">): boolean =>
  cell.numeric || looksLikeFigure(cell.value);

/** A year or a date, which names a row or a column as words do. */
const PERIOD = /^(?:19|20)\d\d(?:-\d\d(?:-\d\d)?)?$/;
const isPeriod = (cell: Pick<Cell, "value">): boolean =>
  PERIOD.test(withoutFootnoteMark(cell.value).text);

/** Whether a row's years or dates name its columns: a row of data may hold one (#2373). */
const headedByPeriods = (cells: readonly Pick<Cell, "value">[]): boolean =>
  cells.filter(isPeriod).length >= 2;

/** Whether a row looks like a header: two cells or more, mostly words, years or dates. */
export function looksLikeHeader(cells: readonly Pick<Cell, "value" | "numeric">[]): boolean {
  if (cells.length < 2) return false;
  const periods = headedByPeriods(cells);
  const names = cells.filter((cell) => !isFigure(cell) || (periods && isPeriod(cell))).length;
  return names * 2 > cells.length;
}

/**
 * Whether a row heads the rows below it: for each of its columns, the first
 * value the table's rows below give that column, where a heading has words
 * over figures and no figure over words. A row of one cell is a section's own
 * label ("2025") and is passed over, as is a missing value ("N/A", "—"). A year
 * among others heads a column of figures, and says nothing over words or years.
 */
function headsBelow(cells: readonly Cell[], below: readonly (readonly Cell[])[]): boolean {
  const rows = below.filter((row) => row.filter((cell) => !isMissing(cell)).length >= 2);
  const valueIn = (column: number): Cell | undefined => {
    for (const row of rows) {
      const value = row.find((each) => each.column === column);
      if (value && !isMissing(value)) return value;
    }
    return undefined;
  };
  const periods = headedByPeriods(cells);
  let heads = false;
  for (const cell of cells) {
    if (isMissing(cell)) continue;
    const under = valueIn(cell.column);
    if (!under) continue;
    if (periods && isPeriod(cell)) {
      if (isFigure(under) && !isPeriod(under)) heads = true;
    } else if (isFigure(cell)) {
      if (!isFigure(under)) return false;
    } else if (isFigure(under)) heads = true;
  }
  return heads;
}

/** The rows a table's header row is looked for among, from its first. */
export const HEADER_ROWS = 10;
/** The most rows that head one table: groups of columns over their columns. */
const MOST_HEADINGS = 3;

type Rows = ReadonlyMap<number, Cell[]>;

/**
 * Whether a row's words stand again beside figures below, as "TBC" and "待定" do and a heading
 * doesn't. Each row's first cell only names it: "Total" can be a column's name and a row's.
 */
function readsAsData(cells: readonly Cell[], below: readonly (readonly Cell[])[]): boolean {
  const words = new Set(
    cells.slice(1).flatMap((cell) => (isMissing(cell) ? [] : [cell.value.trim()])),
  );
  return below.some(
    (row) =>
      row.some((cell) => isFigure(cell) && !isPeriod(cell)) &&
      row.slice(1).some((cell) => words.has(cell.value.trim())),
  );
}

/**
 * Of the first rows of a run, the first that heads the figures of its columns below; where that one
 * is a row of data with words for its figures, the header over it.
 */
function provenHeader(rows: Rows, run: readonly number[]): number | null {
  const belowOf = (row: number) =>
    run.slice(run.indexOf(row) + 1).map((each) => rows.get(each) ?? []);
  const over: number[] = [];
  for (const row of run.slice(0, HEADER_ROWS)) {
    const cells = rows.get(row) ?? [];
    if (!looksLikeHeader(cells)) continue;
    over.push(row);
    if (!headsBelow(cells, belowOf(row))) continue;
    return over.findLast((each) => !readsAsData(rows.get(each) ?? [], belowOf(each))) ?? row;
  }
  return null;
}

/**
 * The sheet's header row: among its first 10 rows, the first whose words head
 * the figures of its columns below. A table of words alone has no kinds to
 * tell its rows apart, and its first header-like row heads it.
 */
export function headerRow(rows: Rows): number | null {
  const numbers = [...rows.keys()].sort((a, b) => a - b);
  const proven = provenHeader(rows, numbers);
  if (proven !== null) return proven;
  const first = numbers.slice(0, HEADER_ROWS);
  if (first.some((number) => (rows.get(number) ?? []).some(isFigure))) return null;
  return first.find((number) => looksLikeHeader(rows.get(number) ?? [])) ?? null;
}

interface Merge {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function mergeOf(range: string): Merge | null {
  const [from, to] = range.split(":").map((each) => parseCellRef(each));
  return from && to ? { top: from.row, bottom: to.row, left: from.column, right: to.column } : null;
}

/** Whether the row above a header row heads groups of its columns, rather than titling the table. */
function headsGroups(
  above: readonly Cell[],
  header: readonly Cell[],
  row: number,
  merges: readonly Merge[],
): boolean {
  if (above.length === 0 || above.some((cell) => isFigure(cell) && !isPeriod(cell))) return false;
  const own = merges.filter((merge) => merge.top === row);
  if (own.some((merge) => merge.bottom > row)) return true;
  const columns = header.map((cell) => cell.column);
  const left = Math.min(...columns);
  const across = own.filter((merge) => merge.right > merge.left);
  if (across.length > 0) return above.length > 1 || across.some((merge) => merge.left > left);
  const starts = above.map((cell) => cell.column);
  const over = starts.map((from, at) => {
    const to = starts[at + 1] ?? Number.POSITIVE_INFINITY;
    return columns.filter((column) => column >= from && column < to).length;
  });
  return over.filter((count) => count >= 2).length >= 2;
}

/** Rows' cells below the merged groups of a row alone: a table beside theirs can have begun its data. */
function underGroups(
  rows: Rows,
  below: readonly number[],
  upper: number,
  merges: readonly Merge[],
): Rows {
  const groups = merges.filter((merge) => merge.top === upper && merge.right > merge.left);
  const isUnder = ({ column }: Cell) =>
    groups.some((group) => group.left <= column && column <= group.right);
  return new Map(below.map((row) => [row, (rows.get(row) ?? []).filter(isUnder)]));
}

/** A table's heading rows, outermost first, from the one row found to head its figures. */
function headingsFrom(
  rows: Rows,
  run: readonly number[],
  found: number,
  merges: readonly Merge[],
): number[] {
  const grouped = (upper: number) =>
    headsGroups(rows.get(upper) ?? [], rows.get(upper + 1) ?? [], upper, merges);
  const headsNext = (upper: number) => {
    const below = run.slice(run.indexOf(upper) + 1);
    return [rows, underGroups(rows, below, upper, merges)].some(
      (each) => provenHeader(each, below) === upper + 1,
    );
  };
  let last = found;
  // Groups over years ("Plan" over 2025 and 2026) look like the header of the years.
  while (grouped(last) && headsNext(last)) last++;
  const headings = [last];
  while (headings.length < MOST_HEADINGS && grouped((headings[0] ?? 0) - 1)) {
    headings.unshift((headings[0] ?? 0) - 1);
  }
  return headings;
}

/** A row's cells, one merged over several columns given in each of them. */
function acrossMerges(cells: readonly Cell[], row: number, merges: readonly Merge[]): Cell[] {
  const across = merges.filter((merge) => merge.top === row && merge.right > merge.left);
  return cells.flatMap((cell) => {
    const { right } = across.find((merge) => merge.left === cell.column) ?? { right: cell.column };
    return Array.from({ length: right - cell.column + 1 }, (_, at) => ({
      ...cell,
      column: cell.column + at,
    }));
  });
}

/** A table of a sheet: its first row, and the rows that head its columns, outermost first. */
export interface SheetTable {
  from: number;
  headings: number[];
}

export interface SheetNames {
  /** The sheet's tables, in order: the first from its first row; a later one after a blank row. */
  tables: SheetTable[];
  /** The cells of each heading row, one merged over several columns given in each of them. */
  headingCells: Map<number, Cell[]>;
  /** The merged cells that name rows ("North" beside its months), by the rows they run over. */
  rowLabels: { top: number; bottom: number; cell: Cell }[];
}

/**
 * What names a sheet's rows and columns. A run of rows after a blank one is a table of its own only
 * when a row of its own heads its figures: rows set apart by a blank one keep the headings above.
 * A CSV's first row is its header, so a later row of years there is data (#3963).
 */
export function sheetNames(rows: Rows, ranges: readonly string[], csv: boolean): SheetNames {
  const numbers = [...rows.keys()].sort((a, b) => a - b);
  const merges = ranges.flatMap((range) => mergeOf(range) ?? []);
  const tables: SheetTable[] = [];
  const first = numbers[0];
  let header = headerRow(rows);
  if (first !== undefined) {
    if (csv && header !== null && headedByPeriods(rows.get(header) ?? [])) header = first;
    const headings = header === null ? [] : headingsFrom(rows, numbers, header, merges);
    tables.push({ from: first, headings });
  }
  const starts = numbers.flatMap((row, at) =>
    at > 0 && row !== (numbers[at - 1] ?? 0) + 1 ? [at] : [],
  );
  starts.forEach((start, index) => {
    const run = numbers.slice(start, starts[index + 1]);
    const from = run[0] ?? 0;
    if (header !== null && from <= header) return;
    const own = provenHeader(rows, run);
    if (own === null || (csv && headedByPeriods(rows.get(own) ?? []))) return;
    tables.push({ from, headings: headingsFrom(rows, run, own, merges) });
  });

  const headingCells = new Map(
    tables
      .flatMap((table) => table.headings)
      .map((row) => [row, acrossMerges(rows.get(row) ?? [], row, merges)]),
  );
  const valueColumns = new Set<number>();
  for (const [row, cells] of rows) {
    if (headingCells.has(row)) continue;
    for (const cell of cells) if (isFigure(cell) && !isPeriod(cell)) valueColumns.add(cell.column);
  }
  const rowLabels = merges.flatMap(({ top, bottom, left }) => {
    if (bottom === top || headingCells.has(top)) return [];
    const cell = rows.get(top)?.find((each) => each.column === left);
    if (!cell || isMissing(cell)) return [];
    const names = !isFigure(cell) || (isPeriod(cell) && !valueColumns.has(left));
    return names ? [{ top, bottom, cell }] : [];
  });
  return { tables, headingCells, rowLabels };
}

const cleanLabel = (text: string): string =>
  text
    .replace(/[\]\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Row label and column heading of a cell on a sheet ("Venue, September"), for cell-note marks.
 * Returns undefined when the sheet has neither for that cell.
 */
export function cellContextReader(sheet: { cells: readonly Cell[]; merges: readonly string[] }) {
  const rows = new Map<number, Cell[]>();
  for (const cell of sheet.cells) {
    const list = rows.get(cell.row);
    if (list) list.push(cell);
    else rows.set(cell.row, [cell]);
  }
  for (const list of rows.values()) list.sort((a, b) => a.column - b.column);
  const names = sheetNames(rows, sheet.merges, false);
  const firstRow = [...rows.keys()].sort((a, b) => a - b)[0];
  return (ref: string): string | undefined => {
    const pos = parseCellRef(ref);
    if (!pos) return undefined;
    const rowCells = rows.get(pos.row) ?? [];
    const leftCell = rowCells.find((cell) => cell.column < pos.column && cleanLabel(cell.value));
    const mergedRow = !leftCell
      ? names.rowLabels.find(
          (each) => each.top <= pos.row && pos.row <= each.bottom && each.cell.column < pos.column,
        )?.cell
      : undefined;
    const rowLabel = cleanLabel(leftCell?.value ?? mergedRow?.value ?? "");
    const table = [...names.tables].reverse().find((each) => each.from <= pos.row);
    let colLabel = "";
    if (table && !table.headings.includes(pos.row)) {
      for (const headingRow of [...table.headings].reverse()) {
        const hit = names.headingCells
          .get(headingRow)
          ?.find((cell) => cell.column === pos.column && cleanLabel(cell.value));
        if (hit) {
          colLabel = cleanLabel(hit.value);
          break;
        }
      }
      if (
        !colLabel &&
        table.headings.length === 0 &&
        firstRow !== undefined &&
        firstRow < pos.row
      ) {
        const top = rows
          .get(firstRow)
          ?.find((cell) => cell.column === pos.column && !isFigure(cell));
        if (top) colLabel = cleanLabel(top.value);
      }
    }
    const parts = [rowLabel, colLabel].filter(
      (each, at, all) => each !== "" && all.indexOf(each) === at,
    );
    return parts.length > 0 ? parts.join(", ").slice(0, 100) : undefined;
  };
}
