/**
 * Resolves Excel chart references against a workbook's live cells and worked formula results
 * (#2079). Never opens external files or network addresses. Pure.
 */
import { type ColourContext, DEFAULT_COLOUR_MAP, readTheme } from "./drawingml";
import type { Sheet, Workbook } from "./grid";
import { isoDateToSerial } from "./numbers";
import {
  type ChartReadResult,
  type ChartSourceRange,
  type ChartValueResolver,
  MAX_CHART_POINTS,
  readChartWithFallback,
} from "./officeChart";
import { cellIndex } from "./sheetLayout";
import {
  classifyWorkbookCell,
  createWorkbookCellIndex,
  formatCodeAt,
  isColHidden,
  isRowHidden,
  visibleRowColCounts,
  type WorkbookCellIndex,
  type WorkedCellMap,
  type WorkedSheetCells,
  workedCellMapFromUnits,
} from "./xlsxChartCells";
import { type ParsedArea, parseFormulaAreas } from "./xlsxChartRef";
import type { ZipArchive } from "./zip";

export {
  createWorkbookCellIndex,
  type WorkbookCellIndex,
  type WorkedCellMap,
  type WorkedSheetCells,
  workedCellMapFromUnits,
};

/** Maximum uncompressed XML bytes read for one chart part. */
export const MAX_CHART_PART_BYTES = 8 * 1024 * 1024;

/** Builds a `ColourContext` for a workbook's DrawingML theme XML (falling back to Office defaults). */
export function workbookColourContext(themeXml?: string): ColourContext {
  return { theme: readTheme(themeXml), map: DEFAULT_COLOUR_MAP };
}

/** Creates a local-cell resolver for Excel chart formulas against `workbook` and `worked` values. */
export function createWorkbookChartResolver(
  workbook: Workbook,
  worked?: WorkedCellMap | null,
  cellIndexArg?: WorkbookCellIndex,
): ChartValueResolver {
  const index = cellIndexArg ?? createWorkbookCellIndex(workbook);
  const { sheetMap, cellMaps, nameIndex } = index;
  const date1904 = workbook.facts?.date1904 === true;
  const sheetOf = (name: string | null): Sheet | undefined =>
    name !== null ? sheetMap.get(name.toLowerCase()) : workbook.sheets[0];

  const reachesPastUnread = (areas: readonly ParsedArea[]): boolean =>
    areas.some((area) => {
      const sheet = sheetOf(area.sheet);
      if (!sheet) return false;
      return Boolean((area.wholeColumn || area.wholeRow) && index.damagedOrCut.has(sheet));
    });

  const iterArea = (
    areas: readonly ParsedArea[],
    plotVisOnly: boolean,
  ): { sheet: Sheet; row: number; col: number }[] | "too-many-points" | null => {
    const coords: { sheet: Sheet; row: number; col: number }[] = [];
    for (const area of areas) {
      const sheet = sheetOf(area.sheet);
      if (!sheet) return null;
      const checkRows = plotVisOnly && (index.hiddenRowsSorted.get(sheet)?.length ?? 0) > 0;
      const checkCols = plotVisOnly && (index.hiddenColsSorted.get(sheet)?.length ?? 0) > 0;
      const { rows, cols } =
        checkRows || checkCols
          ? visibleRowColCounts(index, sheet, area, true)
          : { rows: area.bottom - area.top + 1, cols: area.right - area.left + 1 };
      if (coords.length + rows * cols > MAX_CHART_POINTS) return "too-many-points";
      if (rows === 0 || cols === 0) continue;
      for (let row = area.top; row <= area.bottom; row++) {
        if (checkRows && isRowHidden(sheet, row)) continue;
        for (let col = area.left; col <= area.right; col++) {
          if (checkCols && isColHidden(sheet, col)) continue;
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
  ): { sheet: Sheet; row: number; col: number }[] | "too-many-points" | null => {
    const coords: { sheet: Sheet; row: number; col: number }[] = [];
    for (const area of areas) {
      const sheet = sheetOf(area.sheet);
      if (!sheet) return null;
      const counts = visibleRowColCounts(index, sheet, area, plotVisOnly);
      if (counts.rows === 0 || counts.cols === 0) continue;
      const multiLevel = counts.rows > 1 && counts.cols > 1;
      const useLastRow =
        multiLevel && (orientation ? orientation === "columns" : counts.cols > counts.rows);
      const selectedCount = multiLevel
        ? useLastRow
          ? counts.cols
          : counts.rows
        : counts.rows * counts.cols;
      if (coords.length + selectedCount > MAX_CHART_POINTS) return "too-many-points";
      const rows: number[] = [];
      for (let row = area.top; row <= area.bottom; row++) {
        if (!plotVisOnly || !isRowHidden(sheet, row)) rows.push(row);
      }
      const cols: number[] = [];
      for (let col = area.left; col <= area.right; col++) {
        if (!plotVisOnly || !isColHidden(sheet, col)) cols.push(col);
      }
      const selectedRows = multiLevel && useLastRow ? [rows[rows.length - 1] as number] : rows;
      const selectedCols = multiLevel && !useLastRow ? [cols[cols.length - 1] as number] : cols;
      for (const row of selectedRows) {
        for (const col of selectedCols) coords.push({ sheet, row, col });
      }
    }
    return coords;
  };

  const orientationOf = (areas: readonly ParsedArea[]): "rows" | "columns" | undefined => {
    const first = areas[0];
    if (!first) return undefined;
    let minTop = first.top;
    let maxBottom = first.bottom;
    let minLeft = first.left;
    let maxRight = first.right;
    for (let i = 1; i < areas.length; i++) {
      const area = areas[i] as ParsedArea;
      if (area.top < minTop) minTop = area.top;
      if (area.bottom > maxBottom) maxBottom = area.bottom;
      if (area.left < minLeft) minLeft = area.left;
      if (area.right > maxRight) maxRight = area.right;
    }
    const rowSpan = maxBottom - minTop;
    const colSpan = maxRight - minLeft;
    if (rowSpan > 0 && colSpan === 0) return "rows";
    if (colSpan > 0 && rowSpan === 0) return "columns";
    return undefined;
  };

  const boundsOf = (areas: readonly ParsedArea[]): ChartSourceRange | null => {
    const first = areas[0];
    if (!first) return null;
    const sheet = sheetOf(first.sheet);
    if (!sheet) return null;
    let top = first.top;
    let bottom = first.bottom;
    let left = first.left;
    let right = first.right;
    for (let i = 1; i < areas.length; i++) {
      const area = areas[i] as ParsedArea;
      if (sheetOf(area.sheet) !== sheet) continue;
      if (area.top < top) top = area.top;
      if (area.bottom > bottom) bottom = area.bottom;
      if (area.left < left) left = area.left;
      if (area.right > right) right = area.right;
    }
    return { sheet: sheet.name, top, bottom, left, right };
  };

  const sourceRangeCache = new Map<string, ChartSourceRange | null>();

  const displayAt = (sheet: Sheet, row: number, col: number): string => {
    const at = cellIndex(row, col);
    const workedVal = worked?.get(sheet.name)?.cells.get(at);
    if (workedVal !== undefined) return workedVal;
    const shown = sheet.layout?.shown.get(at)?.text;
    if (shown !== undefined) return shown;
    return cellMaps.get(sheet)?.get(at)?.value ?? "";
  };

  return {
    date1904,
    sourceRangeOf(formula) {
      if (sourceRangeCache.has(formula)) return sourceRangeCache.get(formula) ?? null;
      const parsed = parseFormulaAreas(formula, workbook, sheetMap, nameIndex);
      const result = parsed.kind === "areas" ? boundsOf(parsed.areas) : null;
      sourceRangeCache.set(formula, result);
      return result;
    },
    resolveText(formula) {
      const parsed = parseFormulaAreas(formula, workbook, sheetMap, nameIndex);
      if (parsed.kind !== "areas") return null;
      const coords = iterArea(parsed.areas, false);
      if (!coords || coords === "too-many-points" || coords.length === 0) return null;
      const text = coords
        .map(({ sheet, row, col }) => {
          const outcome = classifyWorkbookCell(workbook, index, worked, date1904, sheet, row, col);
          return outcome.kind === "unknown" ? "" : displayAt(sheet, row, col).trim();
        })
        .filter(Boolean)
        .join(" ");
      return text || null;
    },
    resolveCategories(formula, plotVisOnly, orientation) {
      const parsed = parseFormulaAreas(formula, workbook, sheetMap, nameIndex);
      if (parsed.kind === "too-long") return { status: "unreadable", range: null };
      if (parsed.kind === "too-many-points") return { status: "too-many-points", range: null };
      if (parsed.kind !== "areas") return null;
      const range = boundsOf(parsed.areas);
      if (reachesPastUnread(parsed.areas)) {
        return { status: "past-limit", expectedCount: null, range };
      }
      const coords = iterCategoryArea(parsed.areas, plotVisOnly, orientation);
      if (coords === "too-many-points") return { status: "too-many-points", range };
      if (!coords) return null;
      let pastLimit = false;
      const labels: string[] = [];
      const serials: (number | null)[] = [];
      let firstFormat: string | null = null;
      for (const { sheet, row, col } of coords) {
        const outcome = classifyWorkbookCell(workbook, index, worked, date1904, sheet, row, col);
        if (outcome.kind === "unknown") {
          if (outcome.reason === "not-worked") return { status: "unreadable", range };
          pastLimit = true;
          continue;
        }
        const shown = displayAt(sheet, row, col);
        labels.push(shown);
        serials.push(outcome.kind === "number" ? outcome.value : isoDateToSerial(shown, date1904));
        if (firstFormat === null) {
          const fmt = formatCodeAt(sheet, workbook, row, col);
          if (fmt && !/^general$/i.test(fmt.trim())) firstFormat = fmt;
        }
      }
      if (pastLimit) return { status: "past-limit", expectedCount: coords.length, range };
      return {
        status: "ok",
        labels,
        ...(serials.some((s) => s !== null) && { serials }),
        ...(firstFormat !== null && { format: firstFormat }),
        range,
      };
    },
    resolveValues(formula, plotVisOnly) {
      const parsed = parseFormulaAreas(formula, workbook, sheetMap, nameIndex);
      if (parsed.kind === "too-long") return { status: "unreadable", range: null };
      if (parsed.kind === "too-many-points") return { status: "too-many-points", range: null };
      if (parsed.kind !== "areas") return null;
      const range = boundsOf(parsed.areas);
      const orientation = orientationOf(parsed.areas);
      if (reachesPastUnread(parsed.areas)) {
        return { status: "past-limit", expectedCount: null, range, orientation };
      }
      const coords = iterArea(parsed.areas, plotVisOnly);
      if (coords === "too-many-points") return { status: "too-many-points", range };
      if (!coords) return null;
      let pastLimit = false;
      const values: (number | null)[] = [];
      const pointFormats: (string | null)[] = [];
      for (const { sheet, row, col } of coords) {
        const outcome = classifyWorkbookCell(workbook, index, worked, date1904, sheet, row, col);
        if (outcome.kind === "unknown") {
          if (outcome.reason === "not-worked") return { status: "unreadable", range };
          pastLimit = true;
          continue;
        }
        pointFormats.push(formatCodeAt(sheet, workbook, row, col));
        if (outcome.kind === "number") values.push(outcome.value);
        else if (outcome.kind === "text") values.push(0);
        else values.push(null);
      }
      if (pastLimit) {
        return { status: "past-limit", expectedCount: coords.length, range, orientation };
      }
      return { status: "ok", values, pointFormats, range, orientation };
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
