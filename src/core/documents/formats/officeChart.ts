/**
 * Shared DrawingML chart reader for PowerPoint slides and Excel workbooks (ADR-0011, #2079).
 *
 * Slides call `readChart(xml, context)` with no resolver and draw from the chart's cached values.
 * Workbooks pass a local-cell `resolver` so live cells (including worked formula results and
 * `plotVisOnly` hidden/filtered rows) win over stale caches, falling back to caches only when a
 * reference cannot be resolved in the workbook. External links are never fetched.
 */
import type { ColourContext } from "./drawingml";
import { readChartSeries } from "./officeChartSeries";
import {
  type ChartAxisScale,
  type ChartData,
  type ChartReadResult,
  type ChartSeries,
  type ChartSourceRange,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  MAX_CHART_POINTS,
  MAX_FORMULA_LENGTH,
  type ReadChartOptions,
} from "./officeChartTypes";
import {
  chartKindName,
  chartLines,
  chartTitleOf,
  defaultTextColour,
  firstSourceRange,
  formulaIn,
  lineColour,
  ownFormat,
  readAxisScale,
  textStyle,
  validateValueAxis,
} from "./officeChartXml";
import { child, descendants, elements, local, parseXml, type XmlElement } from "./xml";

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
  const chartGroups = elements(plot).filter((each) => /Chart$/.test(local(each.name)));
  const firstType = chartKindName(chartGroups[0]);
  const titleFormula = formulaIn(child(child(chart, "title") ?? chart, "tx"));
  if (isWorkbook && titleFormula && titleFormula.length > MAX_FORMULA_LENGTH) {
    return unsupported(null, firstType, "no-data", null);
  }
  const explicitTitle = chartTitleOf(chart, resolver);
  const sourceFallback = firstSourceRange(plot, resolver);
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
  const chartDate1904 = child(root, "date1904")?.attrs.val;
  const date1904 = isWorkbook
    ? resolver.date1904 === true
    : chartDate1904 === "1" || chartDate1904 === "true";

  const read = readChartSeries({
    group,
    kind,
    round,
    plotVisOnly,
    date1904,
    context,
    resolver,
    initialSource: sourceFallback,
  });
  if (read.kind === "error") {
    return unsupported(explicitTitle, kind, read.reason, read.sourceRange);
  }
  const { series, totalPoints, sourceRange, firstAxisFormat } = read;
  let categories = read.categories;

  if (isWorkbook && kind === "doughnut" && series.length > 1) {
    return unsupported(explicitTitle, kind, "unsupported-kind", sourceRange);
  }
  if (series.length === 0 || (isWorkbook && totalPoints === 0)) {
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

  const axisIds = elements(group)
    .filter((each) => local(each.name) === "axId")
    .map((each) => each.attrs.val);
  const valueAxisEl =
    valAxes.find((each) => axisIds.includes(child(each, "axId")?.attrs.val ?? "")) ?? valAxes[0];
  const catAxes = elements(plot).filter(
    (each) => local(each.name) === "catAx" || local(each.name) === "dateAx",
  );
  const categoryAxisEl =
    catAxes.find((each) => axisIds.includes(child(each, "axId")?.attrs.val ?? "")) ?? catAxes[0];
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
      labelFormat: series[0]?.labelFormat ?? ownFormat(labelHolder) ?? firstAxisFormat,
      axisFormat:
        ownFormat(valueAxisEl) ??
        (grouping !== "percentStacked" && axisSourceLinked ? firstAxisFormat : null),
      ...(isWorkbook && { dispBlanksAs }),
      ...(isWorkbook && round && { absRoundSlices: true }),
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
