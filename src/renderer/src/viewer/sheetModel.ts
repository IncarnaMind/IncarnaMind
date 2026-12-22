import type { CSSProperties } from "react";
import type { Cell, Sheet } from "../../../core/documents/formats/grid";
import {
  cellIndex,
  type SheetLayout,
  type WorkbookLayout,
} from "../../../core/documents/formats/sheetLayout";
import { parseCellRef } from "../../../shared/units";
import { autoFitUnstatedColumns, csvWidths, fullFont } from "./sheetAutoFit";
import { borderCss, type Edge, fontCss, rowHeightFor } from "./sheetGeometry";
import {
  canvasFont,
  measureSheetText as measure,
  wrappedSheetLines as wrappedLines,
} from "./sheetLoader";

/** The most columns drawn. */
export const MAX_COLUMNS = 256;
/** The space a cell keeps between its text and its edges, as Excel does. */
export const CELL_PADDING = 3;
/** A CSV's default row height. */
const CSV_ROW_HEIGHT = 24;

/** What the grid draws for a sheet: its cells, styles, sizes and merges, worked out once. */
export interface Model {
  cells: Map<number, Cell>;
  look: SheetLayout | null;
  book: WorkbookLayout | null;
  /** The style of each cell format, as CSS, by index. */
  css: CSSProperties[];
  /** A merged range by each cell it covers. */
  merges: Map<number, Merge>;
  rowSizes: Map<number, number>;
  columnSizes: Map<number, number>;
  defaultRow: number;
  defaultColumn: number;
  /** The rows and columns there is something in. */
  usedRows: number;
  usedColumns: number;
  frozen: { rows: number; columns: number };
  gridlines: boolean;
  /** The default font's size, in points. */
  points: number;
  /** Cells' text widths as measured, by `cellIndex`. */
  widths: Map<number, number>;
}

export interface Merge {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export function buildModel(sheet: Sheet, book: WorkbookLayout | null): Model {
  const look = sheet.layout ?? null;
  const cells = new Map(sheet.cells.map((cell) => [cellIndex(cell.row, cell.column), cell]));
  const merges = new Map<number, Merge>();
  for (const range of sheet.merges) {
    const [start, end] = range.split(":");
    const a = parseCellRef(start ?? "");
    const b = parseCellRef(end ?? start ?? "");
    if (!a || !b) continue;
    const merge = { top: a.row, left: a.column, bottom: b.row, right: b.column };
    // Huge merges are rare; the cells past the drawn columns don't matter.
    for (let row = merge.top; row <= Math.min(merge.bottom, merge.top + 5000); row++) {
      for (let column = merge.left; column <= Math.min(merge.right, MAX_COLUMNS); column++) {
        merges.set(cellIndex(row, column), merge);
      }
    }
  }
  const css = (book?.styles ?? []).map((style): CSSProperties => {
    const result: CSSProperties = { ...fontCss(fullFont(style, book)) };
    if (style.fill) result.background = style.fill;
    return result;
  });
  const rowSizes = new Map<number, number>();
  const columnSizes = new Map<number, number>();
  const defaultFont = fullFont(undefined, book);
  const points = defaultFont.size ?? 11;
  if (look) {
    for (const [column, each] of look.columns) {
      if (each.hidden) columnSizes.set(column, 0);
      else if (each.width !== undefined) columnSizes.set(column, each.width);
    }
    autoFitUnstatedColumns({
      sheet,
      look,
      book,
      cells,
      columnSizes,
      merges,
      maxColumns: MAX_COLUMNS,
      cellPadding: CELL_PADDING,
      defaultPoints: points,
      cellIndex,
      canvasFont,
      measure,
    });
    // Rows the file gives no height grow, as Excel's do, to a larger font or wrapped text.
    const grown = new Map<number, number>();
    for (const [at, index] of look.styles) {
      const style = book?.styles[index];
      if (!style) continue;
      const row = Math.floor(at / 16_384);
      const column = at % 16_384;
      if (look.rows.get(row)?.height !== undefined) continue;
      const font = fullFont(style, book);
      let lines = 1;
      const cell = cells.get(at);
      if (style.wrap && cell) {
        const width = (columnSizes.get(column) ?? look.defaultColumnWidth) - 2 * CELL_PADDING;
        const text = look.shown.get(at)?.text ?? cell.value;
        lines = wrappedLines(text, canvasFont(font, points), Math.max(1, width));
      }
      const height = rowHeightFor(font.size ?? points, lines);
      if (height > (grown.get(row) ?? look.defaultRowHeight)) grown.set(row, height);
    }
    for (const [row, height] of grown) rowSizes.set(row, height);
    for (const [row, each] of look.rows) {
      if (each.hidden) rowSizes.set(row, 0);
      else if (each.height !== undefined) rowSizes.set(row, each.height);
    }
  } else {
    for (const [column, width] of csvWidths(sheet, MAX_COLUMNS, measure))
      columnSizes.set(column, width);
  }
  const frozen = look?.frozen ?? { rows: 0, columns: 0 };
  return {
    cells,
    look,
    book,
    css,
    merges,
    rowSizes,
    columnSizes,
    defaultRow: look?.defaultRowHeight ?? CSV_ROW_HEIGHT,
    defaultColumn: look?.defaultColumnWidth ?? 96,
    usedRows: Math.max(sheet.rowCount, look?.extent.rows ?? 0, frozen.rows, 1),
    usedColumns: Math.min(
      MAX_COLUMNS,
      Math.max(sheet.columnCount, look?.extent.columns ?? 0, frozen.columns, 1),
    ),
    frozen,
    gridlines: look?.showGridLines ?? true,
    points,
    widths: new Map(),
  };
}

/** The style index of a cell: its own, else its row's, else its column's. */
export function styleIndexAt(model: Model, row: number, column: number): number {
  const look = model.look;
  if (!look) return 0;
  return (
    look.styles.get(cellIndex(row, column)) ??
    (model.cells.has(cellIndex(row, column))
      ? 0
      : (look.rows.get(row)?.style ?? look.columns.get(column)?.style ?? 0))
  );
}

/** An edge as a CSS border, or the gridline as an inset shadow. */
export function edgeCss(
  edge: Edge,
  side: "right" | "bottom",
  css: CSSProperties,
  shadows: string[],
) {
  if (edge === "grid") {
    shadows.push(
      side === "right" ? "inset -1px 0 0 var(--grid-line)" : "inset 0 -1px 0 var(--grid-line)",
    );
  } else if (edge) {
    css[side === "right" ? "borderRight" : "borderBottom"] = borderCss(edge);
  }
}
