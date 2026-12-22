import type { SourceGrid } from "../shared/charts";
import type { FigureFooting } from "../shared/figureFooting";
import { type TotalRow, type TotalSum, totalSums } from "../shared/totalSum";
import type { AxisInput } from "./figureScheduleFooting";
import { figuresAt } from "./figureScheduleLookups";

const read = new WeakMap<SourceGrid, { rows: TotalRow[]; sums: TotalSum[] }>();

function totalsOf(input: AxisInput) {
  const { grid, spans, occurrences, tableId, roleOf } = input;
  const known = read.get(grid);
  if (known) return known;
  const rows = grid.map((slots, row): TotalRow => {
    const first = slots.flatMap((_, column) => figuresAt(occurrences, tableId, row, column))[0];
    const role = roleOf(first, 0);
    return {
      ...((role === "total" || role === "detail") && { role }),
      slots: slots.map((slot, column) => {
        const placed = spans[row]?.[column];
        return (
          slot && {
            text: slot.text,
            header: slot.header,
            across: placed !== undefined && placed.start < column,
            down: slot.continued === true && placed === undefined,
            span: placed?.span ?? 1,
          }
        );
      }),
    };
  });
  const totals = { rows, sums: totalSums(rows) };
  read.set(grid, totals);
  return totals;
}

/**
 * A column's footings with what `totalSums` settles of them (#2994): a total whose rows agree once
 * their separators and brackets are read alike agrees, and one says otherwise only where the
 * arithmetic leaves its rows in no doubt, or the User said the row is a total.
 */
export function settledByTotals(
  input: AxisInput,
  facts: ReadonlyMap<string, FigureFooting>,
): FigureFooting[] {
  if (facts.size === 0) return [];
  const { rows, sums } = totalsOf(input);
  const idAt = (row: number) =>
    figuresAt(input.occurrences, input.tableId, row, input.fixed)[0]?.id;
  const ids = new Map(rows.map((_, row) => [idAt(row), row] as const));
  const found = new Map(
    sums.filter((sum) => sum.column === input.fixed).map((sum) => [sum.row, sum] as const),
  );
  return [...facts.values()].map((fact) => {
    const row = ids.get(fact.id);
    if (row === undefined || fact.agrees === true) return fact;
    const sum = found.get(row);
    if (sum?.agrees)
      return {
        id: fact.id,
        role: fact.role,
        componentIds: sum.rows.flatMap((part) => idAt(part.row) ?? []),
        excludedIds: fact.excludedIds,
        sum: sum.sum,
        difference: 0,
        agrees: true,
      };
    if (sum && fact.agrees === null)
      return { ...fact, sum: sum.sum, difference: sum.sum - sum.total };
    return fact.agrees === false && !sum && rows[row]?.role !== "total"
      ? { ...fact, agrees: null, inability: "unsettled-figure" as const }
      : fact;
  });
}
