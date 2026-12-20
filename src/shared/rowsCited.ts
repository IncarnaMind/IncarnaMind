import { anchorsOf, parseCellRef, type UnitText } from "./units";

/** Builds a single-cell `rows` Location carrying its 0-based column span. */
export const cellRowLocation = (sheet: string | null, row: number, column: number) => ({
  kind: "rows" as const,
  sheet,
  from: row,
  to: row,
  columns: { from: column, to: column },
});

/** Parses a stored 0-based `{ from, to }` column span, or returns undefined if absent/invalid. */
export function parseColumnSpan(value: unknown): { from: number; to: number } | undefined {
  if (typeof value !== "object" || value === null || !("from" in value) || !("to" in value)) {
    return undefined;
  }
  const { from, to } = value as Record<string, unknown>;
  return typeof from === "number" &&
    typeof to === "number" &&
    Number.isInteger(from) &&
    Number.isInteger(to) &&
    from >= 0 &&
    to >= from
    ? { from, to }
    : undefined;
}

/**
 * The rows and 0-based columns of a sheet a quote covers, by the cells its parts of each Unit
 * hold: the heading row only when it covers no other. `hidden` when every row is one the workbook
 * hides by hand, for the Citation's place to say so (#3963).
 */
export function rowsCited(
  units: readonly UnitText[],
  parts: readonly { unit: number; start: number; end: number }[],
): { rows: number[]; columns?: { from: number; to: number }; hidden?: true } {
  const cells: { row: number; column: number }[] = [];
  const headerCells: { row: number; column: number }[] = [];
  const hiddenRows = new Set<number>();
  for (const part of parts) {
    const unit = units[part.unit] as UnitText;
    for (const row of unit.label?.hiddenRows ?? []) hiddenRows.add(row);
    const headerRow = unit.label?.header ? unit.label.rows?.[0] : undefined;
    for (const anchor of anchorsOf(unit)) {
      if (anchor.start >= part.end || anchor.end <= part.start) continue;
      const cell = parseCellRef(anchor.target);
      if (!cell) continue;
      (cell.row === headerRow ? headerCells : cells).push(cell);
    }
  }
  const cited = cells.length > 0 ? cells : headerCells;
  const rows = cited.map((cell) => cell.row);
  const columns =
    cited.length > 0
      ? {
          from: cited.reduce((min, cell) => Math.min(min, cell.column), Number.POSITIVE_INFINITY),
          to: cited.reduce((max, cell) => Math.max(max, cell.column), 0),
        }
      : undefined;
  return rows.length > 0 && rows.every((row) => hiddenRows.has(row))
    ? { rows, ...(columns && { columns }), hidden: true }
    : { rows, ...(columns && { columns }) };
}
