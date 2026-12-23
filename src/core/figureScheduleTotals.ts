import type { SourceGrid } from "../shared/charts";
import { otherwiseThanSum, sumLike } from "../shared/columnFigures";
import type { FigureFooting } from "../shared/figureFooting";
import type { Figure } from "../shared/figures";
import { type TotalRow, type TotalSum, totalSums } from "../shared/totalSum";
import type { CheckedSum, FigureFinding } from "./api";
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
  // What a check has settled isn't read another way here, and a bracket isn't read as a plus:
  // "Costs (200)" may be a cost, so a total that agrees only without its minus is left open.
  const mayBeRead = ({ row, value }: { row: number; value: number }) =>
    figuresOf(ids.get(row) ?? "").every((figure) =>
      figure.ambiguous.length > 0
        ? value <= 0 || !figure.ambiguous.some(({ kind }) => kind === "sign")
        : Math.abs(figure.value - value) < 1e-9 * Math.abs(value) + 1e-9,
    );
  return [...facts.values()].map((fact) => {
    const row = at.get(fact.id)?.row;
    if (
      row === undefined ||
      fact.agrees === true ||
      (fact.agrees === false && rows[row]?.role === "total")
    )
      return fact;
    const sum = found.get(row);
    if (sum?.agrees && [...sum.rows, { row, value: sum.total }].every(mayBeRead))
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
      return sum && !sum.agrees ? { ...fact, sum: sum.sum, difference: sum.sum - sum.total } : fact;
    const [total] = figuresOf(fact.id);
    return total &&
      otherwiseThanSum(total, fact.componentIds.flatMap(figuresOf), fact.difference ?? 0)
      ? { ...fact, agrees: null, inability: "unsettled-figure" as const }
      : fact;
  });
}

/** A gap the arithmetic leaves open is one once the User's own AI said so of that very sum (#2994). */
export function withConfirmedGaps(
  footing: FigureFinding["footing"],
  total: Figure,
  sums: readonly CheckedSum[] = [],
): FigureFinding["footing"] {
  const confirmed = (sum: number) =>
    sums.some(
      (each) =>
        each.differs && each.says.includes(total.chars) && each.adds === sumLike(total, sum),
    );
  return footing.map((each) =>
    each.axis === "row" && each.agrees === null && each.sum !== null && confirmed(each.sum)
      ? { ...each, agrees: false }
      : each,
  );
}
