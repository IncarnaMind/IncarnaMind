/**
 * Workbook typed-cell check page sizing (#4232):
 * sets the target cell count a sealed workbook Check page aims for before whole-row rounding and
 * the program's result bound, keeping each row's cells together on one page whenever the row fits.
 */

/**
 * Target number of typed workbook cells a sealed Check page aims for before whole-row rounding
 * and the program's result bound (#4232). A page may hold more cells than this target when a row
 * straddles it (by at most half a row) or when a single wide row of up to
 * `MAX_WHOLE_WORKBOOK_ROW_CELLS` cells fits the byte bound on its own.
 * Stays at 10 until real-program measurements choose a higher target.
 */
export const WORKBOOK_CELL_PAGE_CAP = 10;

/**
 * Maximum width of a single workbook row extended whole onto one page (#4232).
 * A row of up to 30 cells stays whole; a wider row is not extended and splits at the draw cap as
 * on main, because a page of 82 cells has never been judged by a real model whereas a 10-cell
 * page has.
 */
export const MAX_WHOLE_WORKBOOK_ROW_CELLS = 30;

/** Appended to `how` only when even the full result bound cannot hold every required Passage of one cell. */
export const WORKBOOK_EVIDENCE_OMITTED_NOTE =
  "Some matching Passages for this page were omitted to fit the result limit; search for any missing Document before judging.";

/**
 * Row key of a workbook cell coordinate (`"Fleet_Figures!B3"` -> `"Fleet_Figures!3"`),
 * or `null` for non-cell lines (sheet headings, narrative lines, Note sentences).
 */
export function workbookRowKeyOf(cell: string | undefined): string | null {
  if (!cell) return null;
  const bang = cell.lastIndexOf("!");
  if (bang < 0) return null;
  const match = /^[A-Z]+(\d+)$/i.exec(cell.slice(bang + 1));
  return match?.[1] ? `${cell.slice(0, bang)}!${match[1]}` : null;
}

/** Whether a list of pending check lines includes workbook cells. */
export function hasWorkbookCells(lines: readonly { cell?: string }[]): boolean {
  return lines.some((line) => workbookRowKeyOf(line.cell) !== null);
}

/**
 * Adjusts a tentative prefix length `count` over an indexed sequence of `length` items so a
 * workbook row is never split across two pages when it can stay whole:
 * - When `allowExtend` is false (a byte/token bound fit), trims back to `rowStart` whenever
 *   `rowStart > 0`, or keeps `count` when the very first row alone exceeds the bound.
 * - When `allowExtend` is true (a cell-count draw cap before byte-bound fitting), leaves rows
 *   wider than `MAX_WHOLE_WORKBOOK_ROW_CELLS` unextended (splitting at `count`, as on main), and
 *   otherwise extends to `rowEnd` whenever `rowStart === 0` or at least half of the straddling
 *   row is already inside `count` (`count - rowStart >= rowEnd - count`).
 */
export function alignWorkbookRowBoundaryLazy(
  length: number,
  count: number,
  cellAt: (index: number) => string | undefined,
  allowExtend: boolean,
  fullRowWidthAt?: (index: number, rowKey: string) => number,
): number {
  if (count <= 0 || count >= length) return count;
  const lastRow = workbookRowKeyOf(cellAt(count - 1));
  if (lastRow === null) return count;
  const nextRow = workbookRowKeyOf(cellAt(count));
  if (lastRow !== nextRow) return count;

  let rowStart = count - 1;
  while (rowStart > 0 && workbookRowKeyOf(cellAt(rowStart - 1)) === lastRow) {
    rowStart -= 1;
  }
  if (!allowExtend) return rowStart > 0 ? rowStart : count;

  let rowEnd = count;
  while (rowEnd < length && workbookRowKeyOf(cellAt(rowEnd)) === lastRow) {
    rowEnd += 1;
  }
  const fullRowWidth = fullRowWidthAt ? fullRowWidthAt(count - 1, lastRow) : rowEnd - rowStart;
  if (fullRowWidth > MAX_WHOLE_WORKBOOK_ROW_CELLS) return count;
  if (rowStart === 0 || count - rowStart >= rowEnd - count) return rowEnd;
  return rowStart;
}

/** Array convenience wrapper around `alignWorkbookRowBoundaryLazy`. */
export function alignWorkbookRowBoundary(
  items: readonly { cell?: string }[],
  count: number,
  allowExtend: boolean,
): number {
  return alignWorkbookRowBoundaryLazy(items.length, count, (i) => items[i]?.cell, allowExtend);
}

/** Whether `next` belongs to the same workbook row as every item already placed in `placed`. */
export function sameFirstWorkbookRow(
  placed: readonly { cell?: string }[],
  next: { cell?: string },
): boolean {
  const firstRow = workbookRowKeyOf(placed[0]?.cell);
  return (
    firstRow !== null &&
    workbookRowKeyOf(next.cell) === firstRow &&
    placed.every((each) => workbookRowKeyOf(each.cell) === firstRow)
  );
}

/** Whether a partial fit stopped in the middle of the page's very first workbook row. */
export function splitFirstWorkbookRow(
  placed: readonly { cell?: string }[],
  entries: readonly { sentence: { cell?: string } }[],
  consumed: number,
  tooLongCount: number,
): boolean {
  if (tooLongCount > 0 || consumed <= 0 || consumed >= entries.length) return false;
  const next = entries[consumed]?.sentence;
  return next !== undefined && sameFirstWorkbookRow(placed, next);
}
