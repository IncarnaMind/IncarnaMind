/**
 * Pure geometry and DOM-area helpers for saving a cited page of a wide sheet (#3963).
 *
 * When the quoted columns already sit inside the 1,000 px capture window, the capture keeps the
 * sheet's first columns as before. When a quote sits further right (or in a single oversized
 * column), the capture slices to the quoted columns — keeping row numbers, column letters, frozen
 * panes and the header row — without shrinking text.
 */
import { CITED_PAGE_WIDTH } from "../../../shared/citedPage";
import type { Axis } from "./sheetGeometry";

/** Width of the visual ellipsis column inserted where columns are skipped during capture. */
export const CAPTURE_GAP_WIDTH = 28;
/** Width of the sheet's row-number header column in `SheetView`. */
export const SHEET_ROW_HEADER_WIDTH = 48;
/** Height of the sheet's column-letter header row in `SheetView`. */
export const SHEET_HEADER_HEIGHT = 24;
/** At most this fraction of content width goes to frozen columns when quoting unfrozen columns. */
const MAX_FROZEN_FRACTION = 0.35;

export interface SheetCapturePlanInput {
  columns: Axis;
  rows: Axis;
  frozen: { rows: number; columns: number };
  headerRow: number | null;
  citedRows: { from: number; to: number };
  citedColumns?: { from: number; to: number };
  /** Leftmost column of a merge touching `citedColumns.from` in `citedRows`, kept only if it fits. */
  leftMergeFrom?: number;
  /** Rightmost column reached by spill or merge from `citedColumns.from` in `citedRows`. */
  leftSpillRight?: number;
  /** Rightmost column reached by spill or merge from `citedColumns.to` in `citedRows`. */
  rightSpillRight?: number;
  viewportWidth?: number;
  rowHeaderWidth?: number;
}

export interface SheetCapturePlan {
  /** True when the capture slices/clamps columns and adds column letters + header/frozen rows. */
  sliced: boolean;
  /** Visible 0-based column indices to draw, in order. */
  shownColumns: number[];
  /** Indices into `shownColumns` before which a narrow `…` column gap cell is drawn. */
  gapBefore: number[];
  /** Width overrides (CSS px) for oversized columns that wrap to stay inside the viewport. */
  columnWidths: ReadonlyMap<number, number>;
  /** Frozen or header rows drawn above `bodyRows` when `sliced` (skipped by quote text). */
  headerRows: number[];
  /** True when visible rows strictly between `headerRows` and `bodyRows` were skipped. */
  rowGap: boolean;
  /** Visible cited rows (`citedRows.from .. citedRows.to`). */
  bodyRows: number[];
}

/** Whether at least one visible index sits strictly between `after` and `before` in O(log N). */
export function hasVisibleBetween(axis: Axis, after: number, before: number): boolean {
  const start = Math.max(axis.first, after + 1);
  return before > start && axis.start(before) > axis.start(start);
}

/** Nearest visible index at or after `from` (falling back to the nearest before `from`). */
function nearestVisible(axis: Axis, from: number, min: number, max: number): number | null {
  const clamped = Math.max(min, Math.min(from, max));
  for (let at = clamped; at <= max; at++) if (axis.size(at) > 0) return at;
  for (let at = clamped - 1; at >= min; at--) if (axis.size(at) > 0) return at;
  return null;
}

/** Appends a run of visible columns starting at `start` within `budget` px, clamping `start` if oversized. */
function appendRun(
  columns: Axis,
  start: number,
  maxEnd: number,
  budget: number,
  into: number[],
  widths: Map<number, number>,
): number {
  let used = 0;
  for (let col = start; col <= maxEnd; col++) {
    const size = columns.size(col);
    if (size === 0) continue;
    if (used === 0) {
      if (size > budget) {
        widths.set(col, budget);
        into.push(col);
        return budget;
      }
      into.push(col);
      used = size;
      continue;
    }
    if (used + size > budget) break;
    into.push(col);
    used += size;
  }
  return used;
}

/**
 * Plans which rows, columns, column-gap indicators, and width clamps `SheetView` renders while
 * capturing a cited page. Pure and deterministic so every layout case can be tested directly.
 */
export function planSheetCapture(input: SheetCapturePlanInput): SheetCapturePlan {
  const { columns, rows, frozen, headerRow, citedRows, citedColumns } = input;
  const viewportWidth = input.viewportWidth ?? CITED_PAGE_WIDTH;
  const rowHeaderWidth = input.rowHeaderWidth ?? SHEET_ROW_HEADER_WIDTH;
  const contentBudget = Math.max(1, viewportWidth - rowHeaderWidth);
  const bodyRows = rows.visible(citedRows.from, citedRows.to);
  const clampCol = (col: number) => Math.max(columns.first, Math.min(col, columns.last));

  if (!citedColumns) {
    const lastInView = columns.indexAt(contentBudget);
    return {
      sliced: false,
      shownColumns: columns.visible(columns.first, lastInView),
      gapBefore: [],
      columnWidths: new Map(),
      headerRows: [],
      rowGap: false,
      bodyRows,
    };
  }

  const from = clampCol(citedColumns.from);
  const to = Math.max(from, clampCol(citedColumns.to));
  const endCol = Math.max(to, clampCol(input.rightSpillRight ?? to));
  const fitsFirstWindow = rowHeaderWidth + columns.start(endCol + 1) <= viewportWidth;
  if (fitsFirstWindow) {
    const lastInView = columns.indexAt(contentBudget);
    return {
      sliced: false,
      shownColumns: columns.visible(columns.first, lastInView),
      gapBefore: [],
      columnWidths: new Map(),
      headerRows: [],
      rowGap: false,
      bodyRows,
    };
  }

  const columnWidths = new Map<number, number>();
  const shownColumns: number[] = [];
  const gapBefore: number[] = [];

  // Frozen columns stay on the left, capped at a fraction of width so they never crowd out or clip
  // the quoted column past `viewportWidth` (never expanding across banner merges into unfrozen cols).
  const frozenEnd =
    from < frozen.columns && to >= frozen.columns
      ? frozen.columns - 1
      : Math.min(frozen.columns, from) - 1;
  const frozenCols = frozenEnd >= columns.first ? columns.visible(columns.first, frozenEnd) : [];
  const frozenBudget = Math.max(1, Math.floor(contentBudget * MAX_FROZEN_FRACTION));
  let aheadWidth = 0;
  for (const col of frozenCols) {
    const size = columns.size(col);
    if (aheadWidth === 0 && size > frozenBudget) {
      columnWidths.set(col, frozenBudget);
      shownColumns.push(col);
      aheadWidth = frozenBudget;
      break;
    }
    if (aheadWidth + size > frozenBudget) break;
    shownColumns.push(col);
    aheadWidth += size;
  }
  const aheadLast = shownColumns.at(-1) ?? columns.first - 1;
  const remaining = Math.max(1, contentBudget - aheadWidth);

  if (to > aheadLast) {
    const unfrozenFrom = nearestVisible(
      columns,
      Math.max(from, aheadLast + 1),
      aheadLast + 1,
      columns.last,
    );
    const unfrozenTo = nearestVisible(columns, to, aheadLast + 1, columns.last);
    if (unfrozenFrom !== null && unfrozenTo !== null) {
      let effectiveFrom = unfrozenFrom;
      if (input.leftMergeFrom !== undefined && input.leftMergeFrom < from) {
        const mergedStart = nearestVisible(
          columns,
          Math.max(clampCol(input.leftMergeFrom), aheadLast + 1),
          aheadLast + 1,
          columns.last,
        );
        if (mergedStart !== null && mergedStart < unfrozenFrom) {
          const mergedGap = hasVisibleBetween(columns, aheadLast, mergedStart);
          const mergedBudget = Math.max(1, remaining - (mergedGap ? CAPTURE_GAP_WIDTH : 0));
          if (columns.start(endCol + 1) - columns.start(mergedStart) <= mergedBudget) {
            effectiveFrom = mergedStart;
          }
        }
      }
      const targetStart = from <= aheadLast ? unfrozenTo : effectiveFrom;
      const singleLeadGap = hasVisibleBetween(columns, aheadLast, targetStart);
      const singleBudget = Math.max(1, remaining - (singleLeadGap ? CAPTURE_GAP_WIDTH : 0));
      const fullLeadGap = hasVisibleBetween(columns, aheadLast, effectiveFrom);
      const fullBudget = Math.max(1, remaining - (fullLeadGap ? CAPTURE_GAP_WIDTH : 0));
      const fullWidth = columns.start(endCol + 1) - columns.start(effectiveFrom);

      if (fullWidth <= fullBudget) {
        if (fullLeadGap) gapBefore.push(shownColumns.length);
        appendRun(columns, effectiveFrom, columns.last, fullBudget, shownColumns, columnWidths);
      } else if (from <= aheadLast || effectiveFrom >= unfrozenTo) {
        if (singleLeadGap) gapBefore.push(shownColumns.length);
        appendRun(columns, targetStart, columns.last, singleBudget, shownColumns, columnWidths);
      } else {
        // Two far-apart unfrozen columns: show a left run and a right run with a gap between.
        const leadGap = hasVisibleBetween(columns, aheadLast, effectiveFrom);
        const twoBudget = Math.max(
          2,
          remaining - (leadGap ? CAPTURE_GAP_WIDTH : 0) - CAPTURE_GAP_WIDTH,
        );
        const leftMax = Math.max(1, Math.floor(twoBudget / 2));
        const leftEnd = Math.min(
          Math.max(effectiveFrom, clampCol(input.leftSpillRight ?? effectiveFrom)),
          unfrozenTo - 1,
        );
        if (leadGap) gapBefore.push(shownColumns.length);
        const leftUsed = appendRun(
          columns,
          effectiveFrom,
          leftEnd,
          leftMax,
          shownColumns,
          columnWidths,
        );
        gapBefore.push(shownColumns.length);
        const rightMax = Math.max(1, twoBudget - leftUsed);
        appendRun(columns, unfrozenTo, columns.last, rightMax, shownColumns, columnWidths);
      }
    }
  }

  const firstCited = bodyRows[0] ?? citedRows.from;
  const headerRows =
    frozen.rows > 0
      ? rows.visible(1, Math.min(frozen.rows, firstCited - 1))
      : headerRow !== null && headerRow < firstCited
        ? rows.visible(headerRow, headerRow)
        : [];
  const lastHeader = headerRows.at(-1);
  const rowGap = lastHeader !== undefined && hasVisibleBetween(rows, lastHeader, firstCited);

  return { sliced: true, shownColumns, gapBefore, columnWidths, headerRows, rowGap, bodyRows };
}

/** Bounds `[from, to)` of the gap-free run of `shownColumns` containing `index`. */
export function runBounds(
  gaps: readonly number[],
  index: number,
  length: number,
): { from: number; to: number } {
  let from = 0;
  let to = length;
  for (const gap of gaps) {
    if (gap <= index) from = gap;
    else {
      to = gap;
      break;
    }
  }
  return { from, to };
}

/** Finds merge-left hint and right spill extents for `citedColumns` without moving `from`. */
export function captureSpills(
  citedRows: { from: number; to: number },
  citedColumns: { from: number; to: number } | undefined,
  mergeLeftOf: (row: number, column: number) => number,
  spillRightOf: (row: number, column: number) => number,
): {
  citedColumns?: { from: number; to: number };
  leftMergeFrom?: number;
  leftSpillRight?: number;
  rightSpillRight?: number;
} {
  if (!citedColumns) return {};
  let leftMergeFrom = citedColumns.from;
  let leftSpillRight = citedColumns.from;
  let rightSpillRight = citedColumns.to;
  for (let row = citedRows.from; row <= citedRows.to; row++) {
    leftMergeFrom = Math.min(leftMergeFrom, mergeLeftOf(row, citedColumns.from));
    leftSpillRight = Math.max(leftSpillRight, spillRightOf(row, citedColumns.from));
    rightSpillRight = Math.max(rightSpillRight, spillRightOf(row, citedColumns.to));
  }
  return {
    citedColumns,
    ...(leftMergeFrom < citedColumns.from && { leftMergeFrom }),
    leftSpillRight,
    rightSpillRight,
  };
}

export { citedAreaCells } from "./SheetGridParts";
