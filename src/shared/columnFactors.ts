/** Which two columns of a table each other column is the product of (#5150). */
import type { Figure } from "./figures";

export type Grid = (Figure | null)[][];

export const LEAST_ROWS = 3;
const SLACK = 1 + 1e-6;

export const isPercent = (figure: Figure) => figure.unit.kind === "percent";
export const isFactor = ({ value }: Figure) => value !== 0 && Math.abs(value) !== 1;
export const half = (figure: Figure) => ((figure.precision ?? 0) / 2) * SLACK;

interface Factors {
  a: number;
  b: number;
  right: number;
}

/**
 * The two columns each column is the product of in the most rows. A sheet of 80 columns has a quarter
 * of a million such threes, so the rows two columns share are found once for all the others.
 */
export function factorsOf(grid: Grid, columns: readonly number[]): Map<number, Factors> {
  const values = (column: number, counts: (figure: Figure) => boolean) =>
    grid.map((figures) => {
      const figure = figures[column];
      return figure && counts(figure) ? figure.value : Number.NaN;
    });
  const factors = new Map(columns.map((column) => [column, values(column, isFactor)]));
  const totals = columns.map((column) => ({
    column,
    value: values(column, (figure) => !isPercent(figure)),
    slack: grid.map((figures) => (figures[column] ? half(figures[column]) : 0)),
  }));
  const found = new Map<number, Factors>();
  for (const b of columns)
    for (const a of columns) {
      if (a >= b) break;
      const [ones = [], others = []] = [factors.get(a), factors.get(b)];
      const products: { row: number; value: number }[] = [];
      for (const [row, one] of ones.entries()) {
        const value = one * (others[row] ?? Number.NaN);
        if (!Number.isNaN(value)) products.push({ row, value });
      }
      if (products.length === 0) continue;
      for (const { column, value, slack } of totals) {
        if (column === a || column === b) continue;
        const right = timesRight(products, value, slack);
        // Of two that do as well, the nearer: a row's number may be its quantity by chance.
        if (right > 0 && right >= (found.get(column)?.right ?? 0))
          found.set(column, { a, b, right });
      }
    }
  return found;
}

function timesRight(
  products: readonly { row: number; value: number }[],
  totals: readonly number[],
  slack: readonly number[],
): number {
  let lines = 0;
  let right = 0;
  for (const { row, value } of products) {
    const total = totals[row] ?? Number.NaN;
    if (Number.isNaN(total)) continue;
    lines++;
    if (Math.abs(value - total) <= (slack[row] ?? 0)) right++;
    // Columns that have nothing to do with each other are told by their first rows.
    if (lines === 12 && right < LEAST_ROWS) return 0;
  }
  return right;
}
