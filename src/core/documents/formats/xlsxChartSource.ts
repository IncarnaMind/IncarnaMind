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
import {
  formatCodeAt,
  isColHidden,
  isRowHidden,
  type ParsedArea,
  parseFormulaAreas,
  parseNumericDisplay,
} from "./xlsxChartRef";
import type { ZipArchive } from "./zip";

/** Maximum uncompressed XML bytes read for one chart part. */
export const MAX_CHART_PART_BYTES = 8 * 1024 * 1024;

export type WorkedCellMap = ReadonlyMap<string, ReadonlyMap<number, string>>;

/** Builds a `ColourContext` for a workbook's DrawingML theme XML (falling back to Office defaults). */
export function workbookColourContext(themeXml?: string): ColourContext {
  return { theme: readTheme(themeXml), map: DEFAULT_COLOUR_MAP };
}

/** Creates a local-cell resolver for Excel chart formulas against `workbook` and `worked` values. */
export function createWorkbookChartResolver(
  workbook: Workbook,
  worked?: WorkedCellMap | null,
): ChartValueResolver {
  const sheetMap = new Map<string, Sheet>();
  const cellMaps = new Map<Sheet, Map<number, Cell>>();
  for (const sheet of workbook.sheets) {
    sheetMap.set(sheet.name.toLowerCase(), sheet);
    const map = new Map<number, Cell>();
    for (const cell of sheet.cells) map.set(cellIndex(cell.row, cell.column), cell);
    cellMaps.set(sheet, map);
  }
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
    date1904: workbook.facts?.date1904 === true,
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
    resolveCategories(formula, plotVisOnly) {
      const areas = parseFormulaAreas(formula, workbook, sheetMap);
      if (!areas) return null;
      const coords = iterArea(areas, plotVisOnly);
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
        if (!formatCode) formatCode = formatCodeAt(sheet, workbook, row, col);
        const at = cellIndex(row, col);
        const cell = cellMaps.get(sheet)?.get(at);
        const workedVal = worked?.get(sheet.name)?.get(at);
        if (cell && (cell.raw !== undefined || cell.numeric || cell.value !== "")) {
          if (cell.raw !== undefined) values.push(cell.raw);
          else if (cell.numeric) values.push(parseNumericDisplay(cell.value) ?? 0);
          else if (/^#N\/A$/i.test(cell.value.trim())) values.push(null);
          else values.push(0);
          continue;
        }
        if (workedVal !== undefined) {
          if (/^#N\/A$/i.test(workedVal.trim())) values.push(null);
          else values.push(parseNumericDisplay(workedVal) ?? 0);
          continue;
        }
        values.push(null);
      }
      return { values, formatCode, range: boundsOf(areas) };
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
