import * as Y from "yjs";
import type { SourceGrid } from "../shared/charts";
import { type FootingEntry, labelRole, singleCellTotalRole } from "../shared/figureFooting";
import type { Figure } from "../shared/figures";
import type { FigureOccurrence } from "./answers/checks/figureOccurrences";
import { figuresAt } from "./figureScheduleLookups";

export interface HorizontalSpan {
  start: number;
  span: number;
}

/**
 * The label naming a row for column-wise footing: prefers a non-continued cell left of `column`
 * whose text names a total/subtotal (e.g. a blank or vertically-merged first column), falling
 * back to the leftmost non-continued non-empty cell left of `column` and then col 0.
 */
export function rowFootingLabel(grid: SourceGrid, row: number, column: number): string {
  const slots = grid[row] ?? [];
  let fallback: string | null = null;
  for (let c = 0; c < column; c++) {
    const slot = slots[c];
    if (!slot || slot.continued) continue;
    const text = slot.text.trim();
    if (!text) continue;
    if (fallback === null) fallback = slot.text;
    if (labelRole(text) !== "detail") return slot.text;
  }
  return fallback ?? slots[0]?.text ?? "";
}

/**
 * For each slot `(row, col)` covered by a cell that starts on `row`, its starting column and
 * horizontal `colspan`. Slots continued vertically from a row above are left undefined.
 */
export function horizontalSpans(
  table: Y.XmlElement | undefined,
  rowCount: number,
  width: number,
): (HorizontalSpan | undefined)[][] {
  const spans: (HorizontalSpan | undefined)[][] = Array.from({ length: rowCount }, () =>
    new Array<HorizontalSpan | undefined>(width).fill(undefined),
  );
  if (!table) return spans;
  const occupied: boolean[][] = Array.from({ length: rowCount }, () =>
    new Array<boolean>(width).fill(false),
  );
  const rows = table.toArray().filter((row): row is Y.XmlElement => row instanceof Y.XmlElement);
  rows.forEach((row, r) => {
    const cells = row
      .toArray()
      .filter((cell): cell is Y.XmlElement => cell instanceof Y.XmlElement);
    const line = occupied[r];
    if (!line) return;
    let col = 0;
    for (const cell of cells) {
      while (col < width && line[col]) col++;
      const colspan = Math.max(1, Number(cell.getAttribute("colspan")) || 1);
      const rowspan = Math.max(1, Number(cell.getAttribute("rowspan")) || 1);
      const placed: HorizontalSpan = { start: col, span: Math.min(colspan, width - col) };
      for (let down = 0; down < rowspan && r + down < rowCount; down++) {
        const occ = occupied[r + down];
        if (!occ) continue;
        for (let across = 0; across < placed.span; across++) {
          occ[col + across] = true;
          if (down === 0) {
            const rowSpans = spans[r];
            if (rowSpans) rowSpans[col + across] = placed;
          }
        }
      }
      col += colspan;
    }
  });
  return spans;
}

function mergedTotalSlot(
  tableId: string,
  grid: SourceGrid,
  row: number,
  span: HorizontalSpan | undefined,
  occurrences: readonly FigureOccurrence[],
  explicitRole: (occurrence: FigureOccurrence) => FootingEntry["role"],
): {
  targetColumn: number;
  occurrence: FigureOccurrence;
  role: Exclude<NonNullable<FootingEntry["role"]>, "detail">;
} | null {
  if (!span || span.span <= 1) return null;
  const origin = grid[row]?.[span.start];
  if (!origin || origin.header || origin.continued) return null;
  const values = figuresAt(occurrences, tableId, row, span.start);
  if (values.length !== 1 || !values[0]) return null;
  const occurrence = values[0];
  const explicit = explicitRole(occurrence);
  if (explicit === "detail") return null;
  const leftRole = labelRole(rowFootingLabel(grid, row, span.start));
  const resolvedRole =
    explicit ?? (leftRole !== "detail" ? leftRole : singleCellTotalRole(origin.text));
  if (!resolvedRole) return null;
  const figureCols: number[] = [];
  for (let c = span.start; c < span.start + span.span; c++) {
    let hasAbove = false;
    for (let above = 0; above < row; above++) {
      const slot = grid[above]?.[c];
      if (!slot || slot.header || slot.continued) continue;
      if (figuresAt(occurrences, tableId, above, c).length === 1) {
        hasAbove = true;
        break;
      }
    }
    if (hasAbove) figureCols.push(c);
  }
  if (figureCols.length !== 1 || figureCols[0] === undefined) return null;
  return { targetColumn: figureCols[0], occurrence, role: resolvedRole };
}

/** Builds footing entries along one row or column axis of a table, including horizontally merged totals. */
export function axisFootingEntries(input: {
  tableId: string;
  grid: SourceGrid;
  spans: readonly (readonly (HorizontalSpan | undefined)[])[];
  occurrences: readonly FigureOccurrence[];
  axis: "row" | "column";
  fixed: number;
  labelAbove: (row: number, column: number) => string;
  readingOf: (occurrence: FigureOccurrence) => Figure;
  roleOf: (occurrence: FigureOccurrence | undefined, column: number) => FootingEntry["role"];
}): FootingEntry[] {
  const { tableId, grid, spans, occurrences, axis, fixed, labelAbove, readingOf, roleOf } = input;
  const width = grid[0]?.length ?? 0;
  const count = axis === "row" ? grid.length : width;
  const entries: FootingEntry[] = [];
  for (let position = 0; position < count; position++) {
    const row = axis === "row" ? position : fixed;
    const column = axis === "row" ? fixed : position;
    const slot = grid[row]?.[column];
    if (!slot || slot.header) continue;
    if (axis === "row") {
      const span = spans[row]?.[column];
      const merged = mergedTotalSlot(tableId, grid, row, span, occurrences, (o) =>
        roleOf(o, column),
      );
      if (merged) {
        if (merged.targetColumn !== column) continue;
        entries.push({
          id: merged.occurrence.id,
          label: rowFootingLabel(grid, row, span?.start ?? column) || slot.text,
          figure: readingOf(merged.occurrence),
          role: merged.role,
        });
        continue;
      }
    }
    if (slot.continued) continue;
    const values = figuresAt(occurrences, tableId, row, column);
    if (axis === "column" && column === 0 && values.length === 0) continue;
    const occurrence = values.length === 1 ? values[0] : undefined;
    const label = axis === "row" ? rowFootingLabel(grid, row, column) : labelAbove(row, column);
    entries.push({
      id: occurrence?.id ?? JSON.stringify(["cell", tableId, row, column]),
      label:
        !occurrence && slot.text.trim() === "" && label.trim() === "" ? "" : label || slot.text,
      figure: occurrence ? readingOf(occurrence) : null,
      role: roleOf(occurrence, column),
    });
  }
  return entries;
}
