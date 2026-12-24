import { inOneUnit, readAlike, sumLike } from "./columnFigures";
import { type FootingEntry, figureFooting } from "./figureFooting";
import { type Cell, columnOf, stylesOf, type TotalRow, type TotalSum, unsure } from "./totalSum";

/** A total and the rows between it and the total above, added to that one in one style. */
function addedOn(cells: readonly Cell[], style: ReturnType<typeof stylesOf>[number]) {
  const read = cells.map((cell) => (cell.figure ? readAlike(cell.figure, style) : null));
  const entries = cells.map(
    (cell, at): FootingEntry => ({
      id: String(at),
      label: cell.label,
      role: at === cells.length - 1 ? "total" : "detail",
      userMarked: false,
      figure: read[at] ? { ...read[at], unit: { kind: "plain" }, scale: 1 } : null,
    }),
  );
  const [footing] = figureFooting(entries);
  const total = cells.at(-1);
  const figure = read.at(-1);
  const parts = (footing?.componentIds ?? []).flatMap((id) => {
    const [cell, part] = [cells[Number(id)], read[Number(id)]];
    return cell && part ? [{ cell, figure: part }] : [];
  });
  return footing && footing.sum !== null && total && figure
    ? inOneUnit([figure, ...parts.map((part) => part.figure)])
      ? { total, figure, parts, footing, sum: footing.sum }
      : null
    : null;
}

/**
 * What a total comes to with the total above it and the rows since, as "Total including VAT" does
 * under "Total excluding VAT" (#5150): each that agrees so, and each that doesn't where `sums`, the
 * totals added up from their rows, says nothing of it.
 */
export function runningSums(rows: readonly TotalRow[], sums: readonly TotalSum[]): TotalSum[] {
  return [...new Set(sums.map((sum) => sum.column))].flatMap((column) => {
    const { heading, cells } = columnOf(rows, column, false);
    const summed = new Map(
      sums.flatMap((sum) => (sum.column === column ? [[sum.row, sum.agrees] as const] : [])),
    );
    const found: TotalSum[] = [];
    cells.forEach((cell, at) => {
      if (cell.role === "detail" || summed.get(cell.row) === true) return;
      const above = cells.findLastIndex((each, index) => index < at && each.role !== "detail");
      if (above < 0 || at - above < 2 || !summed.has(cells[above]?.row ?? -1)) return;
      const tried = stylesOf(cells).map((style) => addedOn(cells.slice(above, at + 1), style));
      const added = tried.find((each) => each?.footing.agrees) ?? tried[0];
      const agrees = added?.footing.agrees === true;
      if (!added || (!agrees && (summed.has(cell.row) || unsure(added, heading, () => true))))
        return;
      summed.set(cell.row, agrees);
      found.push({
        row: cell.row,
        column,
        heading,
        says: cell.text,
        adds: sumLike(added.figure, added.sum),
        sum: added.sum,
        total: added.figure.value,
        agrees,
        rows: added.parts.map((part) => ({
          row: part.cell.row,
          label: part.cell.label,
          figure: part.cell.text,
          value: part.figure.value,
        })),
      });
    });
    return found;
  });
}

const PARTS_WRITTEN = 4;

/** "11,514.00 + 2,302.80", where that is how the rows were added and they are few enough to read. */
export function added({ rows, sum }: TotalSum): string | undefined {
  const total = rows.reduce((all, { value }) => all + value, 0);
  if (rows.length > PARTS_WRITTEN || Math.abs(total - sum) > 1e-6) return undefined;
  return rows
    .map(({ figure, value }, at) =>
      value < 0 && at > 0 ? ` − ${figure.replace(/^[-−(（]|[)）]$/gu, "")}` : ` + ${figure}`,
    )
    .join("")
    .slice(3);
}
