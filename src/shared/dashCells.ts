import type { SourceGrid } from "./charts";
import { figureOf } from "./columnFigures";

const DASH = /^[-–—―−]$/u;

/** Whether a table cell's words are a dash alone. */
export const isDash = (text: string): boolean => DASH.test(text.trim());

/** A figure written in digits: "nil" and "无" read as nought elsewhere, but are words beside a "—". */
const isFigure = (text: string): boolean => /\p{N}/u.test(text) && figureOf(text) !== null;

const columnsRead = new WeakMap<SourceGrid, Map<number, boolean>>();

/**
 * Whether every filled cell of `column`, its headings apart, is a figure or a dash, read once for
 * each grid. A year is a figure here and a date is not.
 */
function holdsOnlyFigures(grid: SourceGrid, column: number): boolean {
  const read = columnsRead.get(grid) ?? new Map<number, boolean>();
  columnsRead.set(grid, read);
  const known = read.get(column);
  if (known !== undefined) return known;
  // A sheet's title and unit can stand over its row of headings.
  const headings = grid.findIndex((row) => row.every((slot) => slot === null || slot.header));
  const only = grid.slice(headings + 1).every((row) => {
    const slot = row[column];
    if (!slot || slot.header || slot.continued || slot.text.trim() === "") return true;
    return isDash(slot.text) || isFigure(slot.text);
  });
  read.set(column, only);
  return only;
}

/**
 * Whether a dash in the `cell`th cell of a table's `row` only says there is no figure: its column
 * holds nothing but figures and dashes. Beside a tick, a cross or a word it can say something, as
 * "—" under "Held" does (#1741).
 */
export function dashGivesNoFigure(grid: SourceGrid, row: number, cell: number): boolean {
  const columns = (grid[row] ?? []).flatMap((slot, at) => (slot && !slot.continued ? [at] : []));
  const column = columns[cell];
  return column !== undefined && holdsOnlyFigures(grid, column);
}
