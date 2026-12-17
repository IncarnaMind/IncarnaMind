import { anchorsOf, parseCellRef, type UnitText } from "./units";

/**
 * The rows of a sheet a quote covers, by the cells its parts of each Unit hold: the heading row
 * only when it covers no other. `hidden` when every one is a row the workbook hides by hand, for
 * the Citation's place to say so (#3963).
 */
export function rowsCited(
  units: readonly UnitText[],
  parts: readonly { unit: number; start: number; end: number }[],
): { rows: number[]; hidden?: true } {
  const rows: number[] = [];
  const headerRows: number[] = [];
  const hiddenRows = new Set<number>();
  for (const part of parts) {
    const unit = units[part.unit] as UnitText;
    for (const row of unit.label?.hiddenRows ?? []) hiddenRows.add(row);
    const headerRow = unit.label?.header ? unit.label.rows?.[0] : undefined;
    for (const anchor of anchorsOf(unit)) {
      if (anchor.start >= part.end || anchor.end <= part.start) continue;
      const row = parseCellRef(anchor.target)?.row;
      if (row === undefined) continue;
      (row === headerRow ? headerRows : rows).push(row);
    }
  }
  const cited = rows.length > 0 ? rows : headerRows;
  return cited.length > 0 && cited.every((row) => hiddenRows.has(row))
    ? { rows: cited, hidden: true }
    : { rows: cited };
}
