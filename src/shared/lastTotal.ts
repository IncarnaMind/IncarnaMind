import type { Figure } from "./figures";
import type { Place } from "./tableWorkings";
import { columnOf, type TotalRow } from "./totalSum";

export interface LastTotal extends Place {
  label: string;
  figure: Figure;
}

/** A table's last total: of its last row with one, the figure furthest right. */
export function lastTotalOf(rows: readonly TotalRow[]): LastTotal | null {
  const width = Math.max(0, ...rows.map(({ slots }) => slots.length));
  let last: LastTotal | null = null;
  for (let column = 1; column < width; column++) {
    const total = columnOf(rows, column, false).cells.findLast(
      ({ role, figure }) => role !== "detail" && figure !== null,
    );
    if (total?.figure && total.row >= (last?.row ?? 0))
      last = { row: total.row, column, label: total.label, figure: total.figure };
  }
  return last;
}
