import type { Sheet } from "../../../core/documents/formats/grid";
import type { SheetLayout, WorkbookLayout } from "../../../core/documents/formats/sheetLayout";
import type { CellStyle, FontStyle } from "../../../core/documents/formats/xlsxStyles";

const AUTO_FIT_SCAN_ROWS = 60;
export const AUTO_FIT_MAX_WIDTH = 320;
const AUTO_FIT_EXTRA_PX = 8;
const CSV_MIN_WIDTH = 56;
const CSV_FONT = "400 13px system-ui, sans-serif";

/** A CSV's column widths: fitted to the widest value among its first rows. */
export function csvWidths(
  sheet: Sheet,
  maxColumns: number,
  measure: (text: string, font: string) => number,
): Map<number, number> {
  const widest = new Map<number, number>();
  for (const cell of sheet.cells) {
    if (cell.row > 500 || cell.column >= maxColumns) continue;
    const width = measure(cell.value, CSV_FONT);
    widest.set(cell.column, Math.max(widest.get(cell.column) ?? 0, width));
  }
  const widths = new Map<number, number>();
  for (const [column, width] of widest) {
    widths.set(
      column,
      Math.round(Math.min(AUTO_FIT_MAX_WIDTH, Math.max(CSV_MIN_WIDTH, width + 18))),
    );
  }
  return widths;
}

interface MergeBounds {
  left: number;
  right: number;
}

/** A style's font, with the workbook's default name and size where it sets none. */
export function fullFont(style: CellStyle | undefined, book: WorkbookLayout | null): FontStyle {
  const base = book?.defaultFont ?? {};
  const font = style?.font ?? base;
  return { ...font, name: font.name ?? base.name, size: font.size ?? base.size ?? 11 };
}

export interface AutoFitOptions {
  sheet: Sheet;
  look: Pick<SheetLayout, "defaultColumnWidth" | "frozen" | "shown" | "styles">;
  book: WorkbookLayout | null;
  cells: ReadonlyMap<number, unknown>;
  columnSizes: Map<number, number>;
  merges: ReadonlyMap<number, MergeBounds>;
  maxColumns: number;
  cellPadding: number;
  defaultPoints: number;
  cellIndex(row: number, column: number): number;
  canvasFont(font: FontStyle, defaultPoints: number): string;
  measure(text: string, font: string): number;
}

/**
 * Fits columns that carry no stated width in the workbook to their visible header and first-screen
 * cells, up to 320 px. Columns with a stated width or hidden state stay untouched (#4226).
 */
export function autoFitUnstatedColumns(options: AutoFitOptions): void {
  const {
    sheet,
    look,
    book,
    cells,
    columnSizes,
    merges,
    maxColumns,
    cellPadding,
    defaultPoints,
    cellIndex,
    canvasFont,
    measure,
  } = options;
  const widest = new Map<number, number>();
  const defaultFontCss = canvasFont(fullFont(undefined, book), defaultPoints);
  const frozenColumns = look.frozen?.columns ?? 0;
  const lastColumn = Math.min(maxColumns - 1, Math.max(sheet.columnCount - 1, 0));

  for (const cell of sheet.cells) {
    if (cell.row > AUTO_FIT_SCAN_ROWS || cell.column >= maxColumns) continue;
    if (columnSizes.has(cell.column)) continue;
    const at = cellIndex(cell.row, cell.column);
    const merge = merges.get(at);
    if (merge && merge.right > merge.left) continue;
    const shown = look.shown.get(at);
    const text = shown?.text ?? cell.value;
    if (!text) continue;
    const styleIndex = look.styles.get(at);
    const style = styleIndex !== undefined ? book?.styles[styleIndex] : undefined;
    const horizontal = style?.horizontal ?? "general";
    if (horizontal === "centerContinuous") continue;
    const canSpillRight =
      !cell.numeric &&
      !style?.wrap &&
      (horizontal === "general" || horizontal === "left") &&
      cell.column >= frozenColumns &&
      cell.column < lastColumn &&
      !cells.has(cellIndex(cell.row, cell.column + 1)) &&
      !merges.has(cellIndex(cell.row, cell.column + 1));
    if (canSpillRight) continue;
    const fontCss = style ? canvasFont(fullFont(style, book), defaultPoints) : defaultFontCss;
    const width = measure(text, fontCss);
    if (width > (widest.get(cell.column) ?? 0)) widest.set(cell.column, width);
  }

  for (const [column, textWidth] of widest) {
    const fitted = Math.round(
      Math.min(
        AUTO_FIT_MAX_WIDTH,
        Math.max(look.defaultColumnWidth, textWidth + 2 * cellPadding + AUTO_FIT_EXTRA_PX),
      ),
    );
    if (fitted > look.defaultColumnWidth) columnSizes.set(column, fitted);
  }
}
