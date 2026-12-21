/**
 * Series reader for DrawingML charts (`officeChart.ts`): resolves values, categories,
 * per-series/per-point label formats, colours and markers. Pure.
 */
import {
  type ColourContext,
  containerColour,
  fillElement,
  numberAttr,
  readFill,
} from "./drawingml";
import {
  type ChartData,
  type ChartSeries,
  type ChartSourceRange,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  MAX_CHART_POINTS,
  MAX_FORMULA_LENGTH,
  MAX_SLIDE_POINTS,
} from "./officeChartTypes";
import {
  accentColour,
  cached,
  cachedEntries,
  cachedFormat,
  completeCachedNumbers,
  completeCachedStrings,
  directSeries,
  formatCachedCategories,
  formulaIn,
  ownFormat,
  pickLabelFormat,
} from "./officeChartXml";
import { child, elements, local, textOf, type XmlElement } from "./xml";

export type ReadSeriesOutcome =
  | {
      kind: "ok";
      series: ChartSeries[];
      categories: string[];
      totalPoints: number;
      sourceRange: ChartSourceRange | null;
      axisFormat: string | null;
    }
  | {
      kind: "error";
      reason: ChartUnsupportedReason;
      sourceRange: ChartSourceRange | null;
    };

function seriesLabelFormatOf(ser: XmlElement, group: XmlElement): string | null {
  const serDLbls = child(ser, "dLbls");
  if (serDLbls && child(serDLbls, "numFmt")) return ownFormat(serDLbls);
  return ownFormat(child(group, "dLbls"));
}

function pointLabelFormatsOf(ser: XmlElement): Map<number, string> {
  const out = new Map<number, string>();
  const serDLbls = child(ser, "dLbls");
  if (!serDLbls) return out;
  for (const item of elements(serDLbls)) {
    if (local(item.name) !== "dLbl") continue;
    const at = numberAttr(child(item, "idx"), "val", -1);
    const fmt = ownFormat(item);
    if (at >= 0 && fmt !== null) out.set(at, fmt);
  }
  return out;
}

/** Reads every direct `<c:ser>` of `group`, resolving live workbook cells or falling back to caches. */
export function readChartSeries(input: {
  group: XmlElement;
  kind: ChartData["kind"];
  grouping: ChartData["grouping"];
  round: boolean;
  plotVisOnly: boolean;
  date1904: boolean;
  context: ColourContext;
  resolver: ChartValueResolver | undefined;
  initialSource: ChartSourceRange | null;
  axisOwnFormat: string | null;
  axisSourceLinked: boolean;
}): ReadSeriesOutcome {
  const { group, kind, grouping, round, plotVisOnly, date1904, context, resolver } = input;
  const isWorkbook = resolver !== undefined;
  const allSeries = directSeries(group);
  const groupNoMarkers = kind === "line" && child(group, "marker")?.attrs.val === "0";
  const maxPoints = isWorkbook ? MAX_CHART_POINTS : MAX_SLIDE_POINTS;
  const varyAttribute = child(group, "varyColors")?.attrs.val;
  const varyColours = round
    ? varyAttribute !== "0"
    : varyAttribute === "1" && allSeries.length === 1;

  let categories: string[] = [];
  let sourceRange: ChartSourceRange | null = input.initialSource;
  let firstAxisFormat: string | null = null;
  let hasFirstAxisFormat = false;
  let totalPoints = 0;

  interface PendingSeries {
    ser: XmlElement;
    index: number;
    name: string;
    values: (number | null)[];
    cellFormats: (string | null)[] | null;
    valFormats: (string | null)[];
    seriesCacheFmt: string | null;
  }
  const pending: PendingSeries[] = [];

  for (const [index, ser] of allSeries.entries()) {
    const tx = child(ser, "tx");
    let name = "";
    if (tx) {
      const txFormula = formulaIn(tx);
      if (isWorkbook && txFormula && txFormula.length > MAX_FORMULA_LENGTH) {
        return { kind: "error", reason: "no-data", sourceRange: null };
      }
      const fromCell = txFormula && resolver ? resolver.resolveText(txFormula) : null;
      name = fromCell ?? (cached(tx, maxPoints)[0] ?? textOf(child(tx, "v") ?? "")).trim();
    }
    const val = child(ser, "val");
    const valFormula = formulaIn(val);
    if (isWorkbook && valFormula && valFormula.length > MAX_FORMULA_LENGTH) {
      return { kind: "error", reason: "no-data", sourceRange: null };
    }
    const valCache = cachedEntries(val, maxPoints);
    const seriesCacheFmt = cachedFormat(val);
    let values: (number | null)[] | null = null;
    let cellFormats: (string | null)[] | null = null;
    let valOrientation: "rows" | "columns" | undefined;
    let hiddenEmptySeries = false;

    if (valFormula && resolver) {
      const resolvedVal = resolver.resolveValues(valFormula, plotVisOnly);
      if (resolvedVal) {
        sourceRange = resolvedVal.range ?? sourceRange;
        if (resolvedVal.status === "ok") {
          values = resolvedVal.values;
          cellFormats = resolvedVal.pointFormats;
          valOrientation = resolvedVal.orientation;
          if (values.length === 0) hiddenEmptySeries = true;
        } else if (resolvedVal.status === "past-limit") {
          const saved = completeCachedNumbers(valCache, resolvedVal.expectedCount);
          if (!saved) {
            return {
              kind: "error",
              reason: "no-data",
              sourceRange: resolvedVal.range ?? sourceRange,
            };
          }
          values = saved;
          valOrientation = resolvedVal.orientation;
        } else {
          return {
            kind: "error",
            reason: resolvedVal.status === "unreadable" ? "no-data" : "too-many-points",
            sourceRange: resolvedVal.range ?? sourceRange,
          };
        }
      }
    }
    if (hiddenEmptySeries) continue;
    if (values === null) {
      if (valCache.values.length === 0 && valFormula && resolver) {
        return { kind: "error", reason: "no-data", sourceRange };
      }
      values = valCache.values.map((value) => {
        const number = Number(value);
        return value === "" || !Number.isFinite(number) ? null : number;
      });
    }
    totalPoints += values.length;
    if (isWorkbook && totalPoints > MAX_CHART_POINTS) {
      return { kind: "error", reason: "too-many-points", sourceRange };
    }
    const cat = child(ser, "cat");
    if (categories.length === 0 && cat) {
      const catFormula = formulaIn(cat);
      if (isWorkbook && catFormula && catFormula.length > MAX_FORMULA_LENGTH) {
        return { kind: "error", reason: "no-data", sourceRange: null };
      }
      const resolvedCat =
        catFormula && resolver
          ? resolver.resolveCategories(catFormula, plotVisOnly, valOrientation)
          : null;
      if (resolvedCat) {
        sourceRange ??= resolvedCat.range;
        if (resolvedCat.status === "ok") {
          categories = resolvedCat.labels;
        } else if (resolvedCat.status === "past-limit") {
          const catCache = cachedEntries(cat, maxPoints);
          const saved = completeCachedStrings(catCache, resolvedCat.expectedCount);
          if (!saved) {
            return {
              kind: "error",
              reason: "no-data",
              sourceRange: resolvedCat.range ?? sourceRange,
            };
          }
          categories = formatCachedCategories(cat, saved, date1904);
        } else {
          return {
            kind: "error",
            reason: resolvedCat.status === "unreadable" ? "no-data" : "too-many-points",
            sourceRange: resolvedCat.range ?? sourceRange,
          };
        }
      } else {
        categories = formatCachedCategories(cat, cached(cat, maxPoints), date1904);
      }
    }

    if (!hasFirstAxisFormat) {
      hasFirstAxisFormat = true;
      firstAxisFormat = cellFormats
        ? (cellFormats[0] ?? null)
        : (valCache.formats[0] ?? seriesCacheFmt);
    }
    pending.push({
      ser,
      index,
      name,
      values,
      cellFormats,
      valFormats: valCache.formats,
      seriesCacheFmt,
    });
  }

  const axisFormat =
    input.axisOwnFormat ??
    (grouping !== "percentStacked" && input.axisSourceLinked ? firstAxisFormat : null);
  const labelAxisFallback = grouping === "percentStacked" ? null : axisFormat;

  const series: ChartSeries[] = pending.map((entry) => {
    const { ser, index, name, values, cellFormats, valFormats, seriesCacheFmt } = entry;
    const ownSeriesFmt = seriesLabelFormatOf(ser, group);
    const pointLabelFmts = pointLabelFormatsOf(ser);
    const pointFormats = values.map((_, at) =>
      pickLabelFormat({
        label: pointLabelFmts.get(at) ?? ownSeriesFmt,
        cell: cellFormats?.[at],
        pointSaved: valFormats[at],
        seriesSaved: seriesCacheFmt,
        axis: labelAxisFallback,
      }),
    );
    const uniformFormat = pointFormats.every((fmt) => fmt === pointFormats[0]);
    const seriesLabelFormat =
      pointFormats[0] ??
      pickLabelFormat({
        label: ownSeriesFmt,
        seriesSaved: seriesCacheFmt,
        axis: labelAxisFallback,
      });

    const order = numberAttr(child(ser, "idx"), "val", index);
    const fill = readFill(fillElement(child(ser, "spPr")), context);
    const line = child(child(ser, "spPr") ?? ser, "ln");
    const lineCol = line ? containerColour(fillElement(line), context) : null;
    const colour =
      kind === "line" && lineCol
        ? lineCol
        : fill?.kind === "solid"
          ? fill.colour
          : fill?.kind === "gradient"
            ? (fill.stops[0]?.colour ?? accentColour(order, context))
            : accentColour(order, context);
    const pointColours: (string | null)[] = values.map((_, at) =>
      varyColours ? accentColour(at, context) : null,
    );
    for (const point of elements(ser).filter((each) => local(each.name) === "dPt")) {
      const at = numberAttr(child(point, "idx"), "val", -1);
      const pointFill = readFill(fillElement(child(point, "spPr")), context);
      if (at >= 0 && at < pointColours.length && pointFill?.kind === "solid") {
        pointColours[at] = pointFill.colour;
      }
    }
    const markerEl = child(ser, "marker");
    const markerSymbol = markerEl ? child(markerEl, "symbol")?.attrs.val : undefined;
    const hideMarkers =
      kind === "line" && (markerSymbol !== undefined ? markerSymbol === "none" : groupNoMarkers);
    return {
      name,
      values,
      colour,
      pointColours,
      labelFormat: seriesLabelFormat,
      ...(!uniformFormat && { pointFormats }),
      ...(hideMarkers && { markers: false }),
    };
  });

  return { kind: "ok", series, categories, totalPoints, sourceRange, axisFormat };
}
