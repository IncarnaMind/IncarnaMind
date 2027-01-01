/** A sheet that starts as a letter does, its table further down (#5150). */
import { figureOf } from "./columnFigures";
import type { TableWorking } from "./tableWorkings";
import type { TotalRow } from "./totalSum";

/**
 * The row that heads a sheet's figures where a letter's lines stand above it, as "Date: 22 December"
 * and "Invoice no. 4711" do; 0 where none does.
 */
export function headingRow(rows: readonly TotalRow[]): number {
  const written = rows.map(({ slots }) =>
    slots.map((slot) => {
      const text = slot && !slot.across && slot.text.trim();
      return !text ? null : figureOf(text) ? "figure" : "words";
    }),
  );
  const headings = written.flatMap((slots, at) =>
    slots.includes("figure") || slots.filter(Boolean).length < 3 ? [] : [at],
  );
  if (headings.every((at) => at === 0)) return 0;
  for (const [row, slots] of written.entries()) {
    const figures = slots.flatMap((slot, column) => (slot === "figure" ? [column] : []));
    if (figures.length < 2) continue;
    const heading = headings.find(
      (at) => at < row && figures.every((column) => written[at]?.[column]),
    );
    if (heading !== undefined) return heading;
  }
  return 0;
}

/** A working of the rows from `rows` down, as the whole table's. */
export const below = (rows: number, working: TableWorking): TableWorking => {
  const down = <P extends { row: number }>(place: P): P => ({ ...place, row: place.row + rows });
  const { sum } = working;
  return {
    ...down(working),
    from: working.from.map(down),
    ...(sum && { sum: { ...down(sum), rows: sum.rows.map(down) } }),
  };
};
