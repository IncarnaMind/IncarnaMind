import type { SourceGrid } from "../shared/charts";
import { otherwiseThanSum } from "../shared/columnFigures";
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
 * their separators and brackets are read alike agrees, one left open has its sum, and one that says
 * otherwise for another reason than a wrong total is left open, unless the User marked it a total.
 */
export function settledByTotals(
  input: AxisInput,
  facts: ReadonlyMap<string, FigureFooting>,
): FigureFooting[] {
  if (facts.size === 0) return [];
  const { rows, sums } = totalsOf(input);
  const at = new Map(
    rows.flatMap((_, row) => {
      const [occurrence] = figuresAt(input.occurrences, input.tableId, row, input.fixed);
      return occurrence ? [[occurrence.id, { row, occurrence }] as const] : [];
    }),
  );
  const ids = new Map([...at].map(([id, { row }]) => [row, id] as const));
  const found = new Map(
    sums.filter((sum) => sum.column === input.fixed).map((sum) => [sum.row, sum] as const),
  );
  const figuresOf = (id: string) => {
    const placed = at.get(id);
    return placed ? [input.readingOf(placed.occurrence)] : [];
  };
  return [...facts.values()].map((fact) => {
    const row = at.get(fact.id)?.row;
    if (
      row === undefined ||
      fact.agrees === true ||
      (fact.agrees === false && rows[row]?.role === "total")
    )
      return fact;
    const sum = found.get(row);
    if (sum?.agrees)
      return {
        id: fact.id,
        role: fact.role,
        componentIds: sum.rows.flatMap((part) => ids.get(part.row) ?? []),
        excludedIds: fact.excludedIds,
        sum: sum.sum,
        difference: 0,
        agrees: true,
      };
    if (fact.agrees === null)
      return sum ? { ...fact, sum: sum.sum, difference: sum.sum - sum.total } : fact;
    const [total] = figuresOf(fact.id);
    return total &&
      otherwiseThanSum(total, fact.componentIds.flatMap(figuresOf), fact.difference ?? 0)
      ? { ...fact, agrees: null, inability: "unsettled-figure" as const }
      : fact;
  });
}
