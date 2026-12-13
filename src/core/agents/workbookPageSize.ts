/**
 * Workbook typed-cell check page sizing (#4232):
 * caps the number of typed workbook cells handed on one page (beside the program's result bound)
 * and keeps each row's cells together on one page whenever the row fits in one.
 */

/**
 * Maximum typed workbook cells handed on one check page (#4232).
 * Stays at 10 until real-program measurements choose the largest cap whose marks hold.
 */
export const WORKBOOK_CELL_PAGE_CAP = 10;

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
 * - If item `count - 1` and item `count` share a workbook row key, trims back to that row's start.
 * - If trimming back would leave 0 items (the very first row on the page is wider than `count`),
 *   extends forward to the end of that row when `extendFirstRow` is true, or keeps `count` when
 *   `extendFirstRow` is false (the single row does not fit the byte/token bound on its own).
 */
export function alignWorkbookRowBoundaryLazy(
  length: number,
  count: number,
  cellAt: (index: number) => string | undefined,
  extendFirstRow: boolean,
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
  if (rowStart > 0) return rowStart;
  if (!extendFirstRow) return count;

  let rowEnd = count;
  while (rowEnd < length && workbookRowKeyOf(cellAt(rowEnd)) === lastRow) {
    rowEnd += 1;
  }
  return rowEnd;
}

/** Array convenience wrapper around `alignWorkbookRowBoundaryLazy`. */
export function alignWorkbookRowBoundary(
  items: readonly { cell?: string }[],
  count: number,
  extendFirstRow: boolean,
): number {
  return alignWorkbookRowBoundaryLazy(items.length, count, (i) => items[i]?.cell, extendFirstRow);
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
