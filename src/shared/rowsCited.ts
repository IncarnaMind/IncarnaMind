import { anchorsOf, parseCellRef, repeatedLines, type UnitText } from "./units";

/** A Citation's Location on rows of a sheet, with optional 0-based column bounds (#3963). */
export interface RowLocation {
  kind: "rows";
  sheet: string | null;
  from: number;
  to: number;
  /** 0-based columns the quote spans, when known (#3963). */
  columns?: { from: number; to: number };
  /** Every row quoted is one the workbook hides by hand (#3963). */
  hidden?: true;
}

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

/** Parses the `rows` branch of a stored Location, preserving optional `columns` and `hidden`. */
export function parseRowsLocation(location: Record<string, unknown>): RowLocation | null {
  const { from, to } = location;
  const isCount = (v: unknown): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= 1;
  if (!isCount(from) || !isCount(to) || to < from) return null;
  const columns = parseColumnSpan(location.columns);
  return {
    kind: "rows",
    sheet: typeof location.sheet === "string" ? location.sheet : null,
    from,
    to,
    ...(columns && { columns }),
    ...(location.hidden === true && { hidden: true as const }),
  };
}

/**
 * The rows and 0-based columns of a sheet a quote covers, by the cells its parts of each Unit
 * hold: a row the Unit only repeats when it covers no other. `hidden` when every row is one the workbook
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
    const repeated = (unit.label?.rows ?? []).slice(0, repeatedLines(unit.label));
    for (const anchor of anchorsOf(unit)) {
      if (anchor.start >= part.end || anchor.end <= part.start) continue;
      const cell = parseCellRef(anchor.target);
      if (!cell) continue;
      (repeated.includes(cell.row) ? headerCells : cells).push(cell);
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
