import * as Y from "yjs";
import type { SourceGrid } from "../shared/charts";
import {
  extendedLabelRole,
  type FigureFooting,
  type FootingEntry,
  figureFooting,
  labelRole,
  singleCellTotalRole,
} from "../shared/figureFooting";
import { type Figure, readFigures } from "../shared/figures";
import type { FigureOccurrence } from "./answers/checks/figureOccurrences";
import { figuresAt } from "./figureScheduleLookups";
import { settledByTotals } from "./figureScheduleTotals";

export interface HorizontalSpan {
  start: number;
  span: number;
}

/**
 * The label naming a row for confirm-only column-wise footing: when col 0 is vertically merged
 * from the row above (`continued: true`), reads the first non-continued non-empty cell left of
 * `column`; otherwise uses col 0 alone so a later column's "Total" value is never misread (#2994).
 */
export function rowFootingLabel(grid: SourceGrid, row: number, column: number): string {
  const slots = grid[row] ?? [];
  const first = slots[0];
  if (!first) return "";
  if (!first.continued) return first.text;
  for (let c = 1; c < column; c++) {
    const slot = slots[c];
    if (!slot || slot.continued) continue;
    if (slot.text.trim()) return slot.text;
  }
  return "";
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
  startRow: number,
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
  const leftRole = extendedLabelRole(rowFootingLabel(grid, row, span.start));
  const resolvedRole =
    explicit ?? (leftRole !== "detail" ? leftRole : singleCellTotalRole(origin.text));
  if (!resolvedRole) return null;
  const figureCols: number[] = [];
  for (let c = span.start; c < span.start + span.span; c++) {
    let hasAbove = false;
    for (let above = startRow; above < row; above++) {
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

export interface AxisInput {
  tableId: string;
  grid: SourceGrid;
  spans: readonly (readonly (HorizontalSpan | undefined)[])[];
  occurrences: readonly FigureOccurrence[];
  axis: "row" | "column";
  fixed: number;
  labelAbove: (row: number, column: number) => string;
  readingOf: (occurrence: FigureOccurrence) => Figure;
  roleOf: (occurrence: FigureOccurrence | undefined, column: number) => FootingEntry["role"];
}

function strictEntries(input: AxisInput): FootingEntry[] {
  const { tableId, grid, occurrences, axis, fixed, labelAbove, readingOf, roleOf } = input;
  const width = grid[0]?.length ?? 0;
  const count = axis === "row" ? grid.length : width;
  const entries: FootingEntry[] = [];
  for (let position = 0; position < count; position++) {
    const row = axis === "row" ? position : fixed;
    const column = axis === "row" ? fixed : position;
    const slot = grid[row]?.[column];
    if (!slot || slot.header || slot.continued) continue;
    const values = figuresAt(occurrences, tableId, row, column);
    if (axis === "column" && column === 0 && values.length === 0) continue;
    const occurrence = values.length === 1 ? values[0] : undefined;
    const label = axis === "row" ? (grid[row]?.[0]?.text ?? "") : labelAbove(row, column);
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

function extendedEntries(
  input: AxisInput,
  options: { skipFirstRow?: boolean; firstRowColumnHeadings?: boolean },
): FootingEntry[] {
  const { tableId, grid, spans, occurrences, axis, fixed, labelAbove, readingOf, roleOf } = input;
  const width = grid[0]?.length ?? 0;
  const count = axis === "row" ? grid.length : width;
  const startRow = options.skipFirstRow ? 1 : 0;
  const entries: FootingEntry[] = [];
  for (let position = 0; position < count; position++) {
    const row = axis === "row" ? position : fixed;
    if (axis === "row" && row < startRow) continue;
    const column = axis === "row" ? fixed : position;
    const slot = grid[row]?.[column];
    if (!slot || slot.header) continue;
    if (axis === "row") {
      const span = spans[row]?.[column];
      const merged = mergedTotalSlot(
        tableId,
        grid,
        row,
        span,
        occurrences,
        (o) => roleOf(o, column),
        startRow,
      );
      if (merged) {
        if (merged.targetColumn !== column) continue;
        entries.push({
          id: merged.occurrence.id,
          label: rowFootingLabel(grid, row, span?.start ?? column) || slot.text,
          figure: readingOf(merged.occurrence),
          role: merged.role,
          userMarked: roleOf(merged.occurrence, column) !== undefined,
        });
        continue;
      }
    }
    if (slot.continued) continue;
    const values = figuresAt(occurrences, tableId, row, column);
    if (axis === "column" && column === 0 && values.length === 0) continue;
    const occurrence = values.length === 1 ? values[0] : undefined;
    const colLabel = options.firstRowColumnHeadings
      ? (grid[0]?.[column]?.text ?? "")
      : labelAbove(row, column);
    const label = axis === "row" ? rowFootingLabel(grid, row, column) : colLabel;
    const explicit = roleOf(occurrence, column);
    const resolved = explicit ?? extendedLabelRole(label);
    entries.push({
      id: occurrence?.id ?? JSON.stringify(["cell", tableId, row, column]),
      label:
        !occurrence && slot.text.trim() === "" && label.trim() === "" ? "" : label || slot.text,
      figure: occurrence ? readingOf(occurrence) : null,
      role: resolved,
      userMarked: explicit !== undefined,
    });
  }
  return entries;
}

const hasMarkedHeader = (grid: SourceGrid): boolean =>
  grid.some((row) => row.some((slot) => slot?.header === true));

function hasExtendedAxisFeatures(input: AxisInput): boolean {
  const { grid, spans, axis, fixed, labelAbove } = input;
  const width = grid[0]?.length ?? 0;
  const count = axis === "row" ? grid.length : width;
  for (let pos = 0; pos < count; pos++) {
    const row = axis === "row" ? pos : fixed;
    const col = axis === "row" ? fixed : pos;
    const slot = grid[row]?.[col];
    if (!slot || slot.header) continue;
    if (axis === "row") {
      const span = spans[row]?.[col];
      if (span && span.span > 1) return true;
      if (grid[row]?.[0]?.continued) return true;
    }
    const label = axis === "row" ? (grid[row]?.[0]?.text ?? "") : labelAbove(row, col);
    if (extendedLabelRole(label) !== labelRole(label)) return true;
  }
  return false;
}

function firstRowHasFigure(input: AxisInput): boolean {
  const slot = input.grid[0]?.[input.fixed];
  if (!slot) return false;
  if (figuresAt(input.occurrences, input.tableId, 0, input.fixed).length > 0) return true;
  if (/\b\d{4}\b/u.test(slot.text)) return true;
  return readFigures(slot.text).length > 0;
}

function firstRowHasTotalColumn(grid: SourceGrid): boolean {
  const row0 = grid[0];
  if (!row0) return false;
  for (let col = 1; col < row0.length; col++) {
    const text = row0[col]?.text ?? "";
    if (extendedLabelRole(text) !== "detail") return true;
  }
  return false;
}

/**
 * Foots one row or column axis of a table:
 * - Pass A runs the strict baseline entries (with exact-label deduction fallback), so "doesn't add
 *   up" is only emitted where baseline footing emits it and never lost unless the table adds up.
 * - Pass B runs extended entries (unmarked figureless row 0 skipped, extended total labels,
 *   vertical-merge first-column labels, single merged cells) in confirm-only mode: agreeing sums
 *   confirm, while non-agreeing ones stay silent (#2994).
 */
export function footTableAxis(input: AxisInput): FigureFooting[] {
  const baseline = figureFooting(strictEntries(input));
  const results = new Map<string, FigureFooting>();
  for (const fact of baseline) results.set(fact.id, fact);

  const unmarked = !hasMarkedHeader(input.grid);
  const candidates: FigureFooting[][] = [];
  if (hasExtendedAxisFeatures(input)) {
    candidates.push(figureFooting(extendedEntries(input, {})));
  }
  if (unmarked && input.axis === "row" && input.grid.length >= 2 && !firstRowHasFigure(input)) {
    candidates.push(figureFooting(extendedEntries(input, { skipFirstRow: true })));
  }
  if (
    unmarked &&
    input.axis === "column" &&
    input.fixed > 0 &&
    firstRowHasTotalColumn(input.grid)
  ) {
    candidates.push(figureFooting(extendedEntries(input, { firstRowColumnHeadings: true })));
  }

  for (const group of candidates) {
    for (const fact of group) {
      if (fact.agrees !== true) continue;
      const existing = results.get(fact.id);
      if (existing && existing.agrees !== null) continue;
      results.set(fact.id, fact);
    }
  }
  return input.axis === "row" ? settledByTotals(input, results) : [...results.values()];
}
