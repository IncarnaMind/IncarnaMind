/**
 * Shared DrawingML chart reader for PowerPoint slides and Excel workbooks (ADR-0011, #2079).
 *
 * Slides call `readChart(xml, context)` with no resolver and draw from the chart's cached values.
 * Workbooks pass a local-cell `resolver` so live cells (including worked formula results and
 * `plotVisOnly` hidden/filtered rows) win over stale caches, falling back to caches only when a
 * reference cannot be resolved in the workbook. External links are never fetched.
 */
import {
  type ColourContext,
  containerColour,
  fillElement,
  numberAttr,
  readFill,
} from "./drawingml";
import {
  accentColour,
  type ChartAxisScale,
  type ChartData,
  type ChartReadResult,
  type ChartSeries,
  type ChartSourceRange,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  cached,
  cachedFormat,
  chartKindName,
  chartLines,
  chartTitleOf,
  defaultTextColour,
  firstSourceRange,
  formatCachedCategories,
  formulaIn,
  lineColour,
  MAX_CHART_POINTS,
  ownFormat,
  type ReadChartOptions,
  readAxisScale,
  textStyle,
  validateValueAxis,
} from "./officeChartTypes";
import { child, descendants, elements, local, parseXml, textOf, type XmlElement } from "./xml";

export {
  type ChartAxisScale,
  type ChartData,
  type ChartReadResult,
  type ChartSeries,
  type ChartSourceRange,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  chartLines,
  MAX_CHART_POINTS,
  type ReadChartOptions,
};

const KINDS: Record<string, ChartData["kind"]> = {
  barChart: "column",
  bar3DChart: "column",
  lineChart: "line",
  line3DChart: "line",
  areaChart: "area",
  area3DChart: "area",
  pieChart: "pie",
  pie3DChart: "pie",
  ofPieChart: "pie",
  doughnutChart: "doughnut",
};

const unsupported = (
  title: string | null,
  chartType: string | null,
  reason: ChartUnsupportedReason,
  source: ChartSourceRange | null,
): ChartReadResult => ({ kind: "unsupported", title, chartType, reason, source });

/** Reads a DrawingML chart part, returning either drawable `ChartData` or a structured fallback. */
export function readChartWithFallback(
  xml: string,
  context: ColourContext,
  options: ReadChartOptions = {},
): ChartReadResult {
  const resolver = options.resolver;
  const root = parseXml(xml);
  const chart = child(root, "chart");
  const plot = chart && child(chart, "plotArea");
  if (!chart || !plot) return unsupported(null, null, "no-data", null);

  const isWorkbook = resolver !== undefined;
  const explicitTitle = chartTitleOf(chart, resolver);
  const sourceFallback = firstSourceRange(plot, resolver);
  const chartGroups = elements(plot).filter((each) => /Chart$/.test(local(each.name)));
  const firstType = chartKindName(chartGroups[0]);
  const valAxes = elements(plot).filter((each) => local(each.name) === "valAx");
  let group: XmlElement | undefined;
  if (isWorkbook) {
    if (chartGroups.length !== 1 || valAxes.length > 1) {
      return unsupported(explicitTitle, firstType, "unsupported-kind", sourceFallback);
    }
    group = chartGroups[0];
  } else {
    group = elements(plot).find((each) => local(each.name) in KINDS);
  }
  let kind = group ? KINDS[local(group.name)] : undefined;
  if (!group || !kind) {
    return unsupported(explicitTitle, firstType, "unsupported-kind", sourceFallback);
  }
  if (kind === "column" && child(group, "barDir")?.attrs.val === "bar") kind = "bar";
  const groupingValue = child(group, "grouping")?.attrs.val;
  const grouping: ChartData["grouping"] =
    groupingValue === "stacked" || groupingValue === "percentStacked"
      ? groupingValue
      : kind === "column" || kind === "bar"
        ? "clustered"
        : "standard";
  const round = kind === "pie" || kind === "doughnut";
  const plotVisOnly = child(chart, "plotVisOnly")?.attrs.val !== "0";
  const blanksAttr = child(chart, "dispBlanksAs")?.attrs.val;
  const dispBlanksAs: ChartData["dispBlanksAs"] =
    blanksAttr === "zero" || blanksAttr === "span" ? blanksAttr : "gap";
  const date1904 = resolver?.date1904 === true;

  const allSeries = elements(group).filter((each) => local(each.name) === "ser");
  const groupNoMarkers = kind === "line" && child(group, "marker")?.attrs.val === "0";
  const maxPoints = isWorkbook ? MAX_CHART_POINTS : undefined;
  const varyAttribute = child(group, "varyColors")?.attrs.val;
  const varyColours = round
    ? varyAttribute !== "0"
    : varyAttribute === "1" && allSeries.length === 1;

  let categories: string[] = [];
  let sourceRange: ChartSourceRange | null = sourceFallback;
  let inferredFormat: string | null = null;
  const series: ChartSeries[] = [];
  let totalPoints = 0;

  for (const [index, ser] of allSeries.entries()) {
    const tx = child(ser, "tx");
    let name = "";
    if (tx) {
      const txFormula = formulaIn(tx);
      const fromCell = txFormula && resolver ? resolver.resolveText(txFormula) : null;
      name = fromCell ?? (cached(tx, maxPoints)[0] ?? textOf(descendants(tx, "v")[0] ?? tx)).trim();
    }
    const val = child(ser, "val");
    const valFormula = formulaIn(val);
    let values: (number | null)[] | null = null;
    let valOrientation: "rows" | "columns" | undefined;
    if (valFormula && resolver) {
      const resolvedVal = resolver.resolveValues(valFormula, plotVisOnly);
      if (resolvedVal) {
        if (resolvedVal.unreadable) {
          return unsupported(explicitTitle, kind, "no-data", resolvedVal.range ?? sourceRange);
        }
        values = resolvedVal.values;
        valOrientation = resolvedVal.orientation;
        sourceRange = resolvedVal.range ?? sourceRange;
        if (!inferredFormat && resolvedVal.formatCode) inferredFormat = resolvedVal.formatCode;
      }
    }
    if (values === null) {
      const rawCached = cached(val, maxPoints);
      if (rawCached.length === 0 && valFormula && resolver) {
        return unsupported(explicitTitle, kind, "no-data", sourceRange);
      }
      values = rawCached.map((value) => {
        const number = Number(value);
        return value === "" || !Number.isFinite(number) ? null : number;
      });
    }
    totalPoints += values.length;
    if (isWorkbook && totalPoints > MAX_CHART_POINTS) {
      return unsupported(explicitTitle, kind, "too-many-points", sourceRange);
    }
    const cat = child(ser, "cat");
    if (categories.length === 0 && cat) {
      const catFormula = formulaIn(cat);
      const resolvedCat =
        catFormula && resolver
          ? resolver.resolveCategories(catFormula, plotVisOnly, valOrientation)
          : null;
      if (resolvedCat) {
        categories = resolvedCat.labels;
        sourceRange ??= resolvedCat.range;
      } else {
        categories = formatCachedCategories(cat, cached(cat, maxPoints), date1904);
      }
    }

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
    series.push({ name, values, colour, pointColours, ...(hideMarkers && { markers: false }) });
  }

  if (series.length === 0 || totalPoints === 0) {
    return unsupported(explicitTitle, kind, "no-data", sourceRange);
  }
  const hasAnyNumber = series.some((each) => each.values.some((v) => v !== null));
  if (isWorkbook && !hasAnyNumber && dispBlanksAs !== "zero") {
    return unsupported(explicitTitle, kind, "no-data", sourceRange);
  }

  const longest = Math.max(...series.map((each) => each.values.length));
  if (categories.length < longest) {
    categories = Array.from({ length: longest }, (_, at) => categories[at] || String(at + 1));
  }

  const titleElement = child(chart, "title");
  const deleted = child(chart, "autoTitleDeleted")?.attrs.val === "1";
  let title = explicitTitle;
  if (titleElement && !title && series.length === 1) title = series[0]?.name || null;
  if (!titleElement && !deleted && series.length === 1 && round) {
    title = series[0]?.name || null;
  }

  const valueAxisEl = valAxes[0];
  const categoryAxisEl = child(plot, "catAx") ?? child(plot, "dateAx");
  const validated = validateValueAxis(readAxisScale(valueAxisEl), grouping, series, isWorkbook);
  if (validated.invalid) return unsupported(title, kind, "unsupported-axis", sourceRange);
  const valueAxis = validated.scale;
  const categoryReversed =
    categoryAxisEl !== undefined &&
    child(child(categoryAxisEl, "scaling") ?? categoryAxisEl, "orientation")?.attrs.val ===
      "maxMin";
  const skipRaw = Number(categoryAxisEl && child(categoryAxisEl, "tickLblSkip")?.attrs.val);
  const categoryLabelSkip = Number.isInteger(skipRaw) && skipRaw >= 1 ? skipRaw : undefined;

  const legendEl = child(chart, "legend");
  const pos = legendEl ? (child(legendEl, "legendPos")?.attrs.val ?? "r") : null;
  const legend: ChartData["legend"] =
    pos === "b" ? "bottom" : pos === "t" ? "top" : pos === "l" ? "left" : pos ? "right" : null;
  const labelEls = descendants(group, "dLbls");
  const showVal = labelEls.some((each) => child(each, "showVal")?.attrs.val === "1");
  const showPercent = labelEls.some((each) => child(each, "showPercent")?.attrs.val === "1");
  const gridlines = valueAxisEl ? child(valueAxisEl, "majorGridlines") !== undefined : false;
  const axisText = textStyle(valueAxisEl, context);
  const categoryText = textStyle(categoryAxisEl, context);
  const labelHolder =
    descendants(group, "ser")
      .map((ser) => child(ser, "dLbls"))
      .find((each) => each !== undefined) ?? child(group, "dLbls");
  const labelText = textStyle(labelHolder, context);
  const sourceFormat = inferredFormat ?? cachedFormat(descendants(group, "val")[0]);
  const valueFormat = valueAxisEl ? child(valueAxisEl, "numFmt") : undefined;
  const axisSourceLinked =
    valueFormat === undefined ? resolver !== undefined : valueFormat.attrs.sourceLinked === "1";

  return {
    kind: "chart",
    source: sourceRange,
    data: {
      kind,
      grouping,
      title,
      categories,
      series,
      legend,
      dataLabels: showVal || showPercent,
      ...(round && showPercent && !showVal && { dataLabelPercent: true }),
      gridlines,
      textColour: axisText.colour ?? categoryText.colour ?? defaultTextColour(context),
      textSize: axisText.size ?? categoryText.size,
      labelSize: labelText.size,
      labelColour: labelText.colour,
      gridColour: lineColour(valueAxisEl && child(valueAxisEl, "majorGridlines"), context),
      axisColour: lineColour(categoryAxisEl, context),
      labelFormat: ownFormat(labelHolder) ?? sourceFormat,
      axisFormat:
        ownFormat(valueAxisEl) ??
        (grouping !== "percentStacked" && axisSourceLinked ? sourceFormat : null),
      ...(isWorkbook && { dispBlanksAs }),
      ...(valueAxis !== undefined && { valueAxis }),
      ...(categoryReversed && { categoryReversed: true }),
      ...(categoryLabelSkip !== undefined && { categoryLabelSkip }),
      ...(date1904 && { date1904: true }),
    },
  };
}

/** A chart part's XML as `ChartData`; null for a kind the renderer doesn't draw. */
export function readChart(
  xml: string,
  context: ColourContext,
  options?: ReadChartOptions,
): ChartData | null {
  const result = readChartWithFallback(xml, context, options);
  return result.kind === "chart" ? result.data : null;
}
