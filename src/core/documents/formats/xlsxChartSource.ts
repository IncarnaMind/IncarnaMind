/**
 * Resolves Excel chart references against a workbook's live cells and worked formula results
 * (#2079). Never opens external files or network addresses. Pure.
 */
import { type ColourContext, DEFAULT_COLOUR_MAP, readTheme } from "./drawingml";
import type { Cell, Sheet, Workbook } from "./grid";
import {
  type ChartReadResult,
  type ChartSourceRange,
  type ChartValueResolver,
  MAX_CHART_POINTS,
  readChartWithFallback,
} from "./officeChart";
import { cellIndex } from "./sheetLayout";
import { parseCellNumber } from "./xlsxChartNumber";
import {
  formatCodeAt,
  isColHidden,
  isRowHidden,
  type ParsedArea,
  parseFormulaAreas,
} from "./xlsxChartRef";
import type { ZipArchive } from "./zip";

/** Maximum uncompressed XML bytes read for one chart part. */
export const MAX_CHART_PART_BYTES = 8 * 1024 * 1024;

export type WorkedCellMap = ReadonlyMap<string, ReadonlyMap<number, string>>;

/** Prebuilt per-workbook cell lookup shared across all charts and worked-value refreshes (#2079). */
export interface WorkbookCellIndex {
  readonly sheetMap: ReadonlyMap<string, Sheet>;
  readonly cellMaps: ReadonlyMap<Sheet, ReadonlyMap<number, Cell>>;
}

/** Builds a `ColourContext` for a workbook's DrawingML theme XML (falling back to Office defaults). */
export function workbookColourContext(themeXml?: string): ColourContext {
  return { theme: readTheme(themeXml), map: DEFAULT_COLOUR_MAP };
}

/** Indexes every sheet's cells once per workbook so sheets with many charts don't re-scan cells. */
export function createWorkbookCellIndex(workbook: Workbook): WorkbookCellIndex {
  const sheetMap = new Map<string, Sheet>();
  const cellMaps = new Map<Sheet, Map<number, Cell>>();
  for (const sheet of workbook.sheets) {
    sheetMap.set(sheet.name.toLowerCase(), sheet);
    const map = new Map<number, Cell>();
    for (const cell of sheet.cells) map.set(cellIndex(cell.row, cell.column), cell);
    cellMaps.set(sheet, map);
  }
  return { sheetMap, cellMaps };
}

/** Creates a local-cell resolver for Excel chart formulas against `workbook` and `worked` values. */
export function createWorkbookChartResolver(
  workbook: Workbook,
  worked?: WorkedCellMap | null,
  index?: WorkbookCellIndex,
): ChartValueResolver {
  const { sheetMap, cellMaps } = index ?? createWorkbookCellIndex(workbook);
  const date1904 = workbook.facts?.date1904 === true;
  const sheetOf = (name: string | null): Sheet | undefined =>
    name !== null ? sheetMap.get(name.toLowerCase()) : workbook.sheets[0];

  const iterArea = (
    areas: readonly ParsedArea[],
    plotVisOnly: boolean,
  ): { sheet: Sheet; row: number; col: number }[] | null => {
    const coords: { sheet: Sheet; row: number; col: number }[] = [];
    for (const area of areas) {
      const sheet = sheetOf(area.sheet);
      if (!sheet) return null;
      const cellCount = (area.bottom - area.top + 1) * (area.right - area.left + 1);
      if (coords.length + cellCount > MAX_CHART_POINTS + 1) {
        return Array.from({ length: MAX_CHART_POINTS + 1 }, () => ({ sheet, row: 1, col: 0 }));
      }
      for (let row = area.top; row <= area.bottom; row++) {
        if (plotVisOnly && isRowHidden(sheet, row)) continue;
        for (let col = area.left; col <= area.right; col++) {
          if (plotVisOnly && isColHidden(sheet, col)) continue;
          coords.push({ sheet, row, col });
        }
      }
    }
    return coords;
  };

  const iterCategoryArea = (
    areas: readonly ParsedArea[],
    plotVisOnly: boolean,
    orientation?: "rows" | "columns",
  ): { sheet: Sheet; row: number; col: number }[] | null => {
    const coords: { sheet: Sheet; row: number; col: number }[] = [];
    for (const area of areas) {
      const sheet = sheetOf(area.sheet);
      if (!sheet) return null;
      const rows: number[] = [];
      for (let row = area.top; row <= area.bottom; row++) {
        if (!plotVisOnly || !isRowHidden(sheet, row)) rows.push(row);
      }
      const cols: number[] = [];
      for (let col = area.left; col <= area.right; col++) {
        if (!plotVisOnly || !isColHidden(sheet, col)) cols.push(col);
      }
      if (rows.length === 0 || cols.length === 0) continue;
      // Multi-level categories (`multiLvlStrRef`, e.g. A1:B3): take the level nearest the axis —
      // the last column when points run down, or the last row when points run across.
      const multiLevel = rows.length > 1 && cols.length > 1;
      const useLastRow =
        multiLevel && (orientation ? orientation === "columns" : cols.length > rows.length);
      const selectedRows = multiLevel && useLastRow ? [rows[rows.length - 1] as number] : rows;
      const selectedCols = multiLevel && !useLastRow ? [cols[cols.length - 1] as number] : cols;
      if (coords.length + selectedRows.length * selectedCols.length > MAX_CHART_POINTS + 1) {
        return Array.from({ length: MAX_CHART_POINTS + 1 }, () => ({ sheet, row: 1, col: 0 }));
      }
      for (const row of selectedRows) {
        for (const col of selectedCols) coords.push({ sheet, row, col });
      }
    }
    return coords;
  };

  const orientationOf = (areas: readonly ParsedArea[]): "rows" | "columns" | undefined => {
    const first = areas[0];
    if (!first) return undefined;
    const rowSpan = Math.max(...areas.map((a) => a.bottom)) - Math.min(...areas.map((a) => a.top));
    const colSpan = Math.max(...areas.map((a) => a.right)) - Math.min(...areas.map((a) => a.left));
    if (rowSpan > 0 && colSpan === 0) return "rows";
    if (colSpan > 0 && rowSpan === 0) return "columns";
    return undefined;
  };

  const boundsOf = (areas: readonly ParsedArea[]): ChartSourceRange | null => {
    const first = areas[0];
    if (!first) return null;
    const sheet = sheetOf(first.sheet);
    if (!sheet) return null;
    const sameSheet = areas.filter((a) => sheetOf(a.sheet) === sheet);
    return {
      sheet: sheet.name,
      top: Math.min(...sameSheet.map((a) => a.top)),
      bottom: Math.max(...sameSheet.map((a) => a.bottom)),
      left: Math.min(...sameSheet.map((a) => a.left)),
      right: Math.max(...sameSheet.map((a) => a.right)),
    };
  };

  const displayAt = (sheet: Sheet, row: number, col: number): string => {
    const at = cellIndex(row, col);
    const workedVal = worked?.get(sheet.name)?.get(at);
    if (workedVal !== undefined) return workedVal;
    const shown = sheet.layout?.shown.get(at)?.text;
    if (shown !== undefined) return shown;
    return cellMaps.get(sheet)?.get(at)?.value ?? "";
  };

  return {
    date1904,
    sourceRangeOf(formula) {
      const areas = parseFormulaAreas(formula, workbook, sheetMap);
      return areas ? boundsOf(areas) : null;
    },
    resolveText(formula) {
      const areas = parseFormulaAreas(formula, workbook, sheetMap);
      if (!areas) return null;
      const coords = iterArea(areas, false);
      if (!coords || coords.length === 0) return null;
      const text = coords
        .map(({ sheet, row, col }) => displayAt(sheet, row, col).trim())
        .filter(Boolean)
        .join(" ");
      return text || null;
    },
    resolveCategories(formula, plotVisOnly, orientation) {
      const areas = parseFormulaAreas(formula, workbook, sheetMap);
      if (!areas) return null;
      const coords = iterCategoryArea(areas, plotVisOnly, orientation);
      if (!coords) return null;
      return {
        labels: coords.map(({ sheet, row, col }) => displayAt(sheet, row, col)),
        range: boundsOf(areas),
      };
    },
    resolveValues(formula, plotVisOnly) {
      const areas = parseFormulaAreas(formula, workbook, sheetMap);
      if (!areas) return null;
      const coords = iterArea(areas, plotVisOnly);
      if (!coords) return null;
      let formatCode: string | null = null;
      const values: (number | null)[] = [];
      for (const { sheet, row, col } of coords) {
        const cellFormat = formatCodeAt(sheet, workbook, row, col);
        if (!formatCode && cellFormat) formatCode = cellFormat;
        const at = cellIndex(row, col);
        const cell = cellMaps.get(sheet)?.get(at);
        const workedVal = worked?.get(sheet.name)?.get(at);
        if (cell && (cell.raw !== undefined || cell.numeric || cell.value !== "")) {
          if (cell.raw !== undefined) {
            values.push(cell.raw);
          } else if (cell.numeric) {
            const parsed = parseCellNumber(cell.value, cellFormat, date1904);
            if (parsed.kind === "unreadable") {
              return { values: [], formatCode, range: boundsOf(areas), unreadable: true };
            }
            values.push(parsed.kind === "blank" ? null : parsed.value);
          } else if (/^#N\/A$/i.test(cell.value.trim())) {
            values.push(null);
          } else {
            values.push(0);
          }
          continue;
        }
        if (workedVal !== undefined) {
          const parsed = parseCellNumber(workedVal, cellFormat, date1904);
          if (parsed.kind === "unreadable") {
            return { values: [], formatCode, range: boundsOf(areas), unreadable: true };
          }
          values.push(parsed.kind === "blank" ? null : parsed.value);
          continue;
        }
        values.push(null);
      }
      return {
        values,
        formatCode,
        range: boundsOf(areas),
        orientation: orientationOf(areas),
      };
    },
  };
}

/** Reads and resolves one Excel chart XML against the workbook's cells and theme. */
export function readWorkbookChart(
  xml: string,
  workbook: Workbook,
  worked?: WorkedCellMap | null,
  themeXml?: string,
): ChartReadResult {
  const resolver = createWorkbookChartResolver(workbook, worked);
  const context = workbookColourContext(themeXml ?? workbook.layout?.themeXml);
  return readChartWithFallback(xml, context, { resolver });
}

/** Reads a chart part from a workbook ZIP archive within unpacked-part limits. */
export async function readWorkbookChartPart(
  zip: ZipArchive,
  part: string,
  workbook: Workbook,
  worked?: WorkedCellMap | null,
  themeXml?: string,
): Promise<ChartReadResult> {
  if (!zip.has(part)) {
    return { kind: "unsupported", title: null, chartType: null, reason: "no-data", source: null };
  }
  let xml: string | undefined;
  try {
    xml = await zip.readText(part, MAX_CHART_PART_BYTES);
  } catch {
    return { kind: "unsupported", title: null, chartType: null, reason: "no-data", source: null };
  }
  if (!xml) {
    return { kind: "unsupported", title: null, chartType: null, reason: "no-data", source: null };
  }
  try {
    return readWorkbookChart(xml, workbook, worked, themeXml);
  } catch {
    return { kind: "unsupported", title: null, chartType: null, reason: "no-data", source: null };
  }
}
