/**
 * Shared DrawingML chart reader for PowerPoint slides and Excel workbooks (ADR-0011, #2079, #4908).
 *
 * Slides call `readChart(xml, context)` with no resolver and draw from the chart's cached values.
 * Workbooks pass a local-cell `resolver` so live cells (including worked formula results and
 * `plotVisOnly` hidden/filtered rows) win over stale caches, falling back to caches only when a
 * reference cannot be resolved in the workbook. External links are never fetched.
 */
import type { ColourContext } from "./drawingml";
import {
  buildDateAxis,
  buildSecondaryAxis,
  readAxisScale,
  resolvePlotAxes,
  validateValueAxis,
} from "./officeChartAxes";
import { readChartSeries } from "./officeChartSeries";
import { chartLines, chartText } from "./officeChartText";
import {
  type ChartAxisScale,
  type ChartData,
  type ChartDateAxis,
  type ChartReadResult,
  type ChartSecondaryAxis,
  type ChartSeries,
  type ChartSeriesKind,
  type ChartSourceRange,
  type ChartTimeUnit,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  MAX_CHART_POINTS,
  MAX_FORMULA_LENGTH,
  type ReadChartOptions,
} from "./officeChartTypes";
import {
  categoryAxisOf,
  chartKindName,
  chartTitleOf,
  defaultTextColour,
  directChartGroups,
  directSeries,
  firstSourceRange,
  formulaIn,
  lineColour,
  ownFormat,
  pickLabelFormat,
  textStyle,
} from "./officeChartXml";
import { child, parseXml, type XmlElement } from "./xml";

export {
  type ChartAxisScale,
  type ChartData,
  type ChartDateAxis,
  type ChartReadResult,
  type ChartSecondaryAxis,
  type ChartSeries,
  type ChartSeriesKind,
  type ChartSourceRange,
  type ChartTimeUnit,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  chartLines,
  chartText,
  MAX_CHART_POINTS,
  pickLabelFormat,
  type ReadChartOptions,
};

const unsupported = (
  title: string | null,
  chartType: string | null,
  reason: ChartUnsupportedReason,
  source: ChartSourceRange | null,
): ChartReadResult => ({ kind: "unsupported", title, chartType, reason, source });

const isSourceLinked = (axisEl: XmlElement | undefined, hasResolver: boolean): boolean => {
  const numFmt = axisEl ? child(axisEl, "numFmt") : undefined;
  return numFmt === undefined ? hasResolver : numFmt.attrs.sourceLinked === "1";
};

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
  const rawGroups = directChartGroups(plot);
  const firstType = chartKindName(rawGroups[0]);
  const titleFormula = formulaIn(child(child(chart, "title") ?? chart, "tx"));
  if (isWorkbook && titleFormula && titleFormula.length > MAX_FORMULA_LENGTH) {
    return unsupported(null, firstType, "no-data", null);
  }
  const explicitTitle = chartTitleOf(chart, resolver);
  const sourceFallback = firstSourceRange(plot, resolver);

  const plotAxes = resolvePlotAxes(plot);
  if (!plotAxes.ok) {
    return unsupported(explicitTitle, firstType, plotAxes.reason, sourceFallback);
  }
  const { groups, kind, primaryValAxisEl, secondaryValAxisEl, categoryAxisEl, dateAxisEl } =
    plotAxes.resolved;
  const isCombo = kind === "combo";
  const round = kind === "pie" || kind === "doughnut";
  const plotVisOnly = child(chart, "plotVisOnly")?.attrs.val !== "0";
  const blanksAttr = child(chart, "dispBlanksAs")?.attrs.val;
  const dispBlanksAs: ChartData["dispBlanksAs"] =
    blanksAttr === "zero" || blanksAttr === "span" ? blanksAttr : "gap";
  const chartDate1904 = child(root, "date1904")?.attrs.val;
  const date1904 = isWorkbook
    ? resolver.date1904 === true
    : chartDate1904 === "1" || chartDate1904 === "true";

  const series: ChartSeries[] = [];
  let categories: string[] = [];
  let dateSerials: (number | null)[] = [];
  let categoryFormat: string | null = null;
  let sourceRange: ChartSourceRange | null = sourceFallback;
  let totalPoints = 0;
  let primaryAxisFormat: string | null = null;
  let secondaryAxisFormat: string | null = null;
  let hasPrimaryFmt = false;
  let hasSecondaryFmt = false;

  for (const grp of groups) {
    const read = readChartSeries({
      group: grp.element,
      kind: grp.kind,
      grouping: grp.grouping,
      round,
      plotVisOnly,
      date1904,
      context,
      resolver,
      initialSource: sourceRange,
      axisOwnFormat: ownFormat(grp.valAxisEl),
      axisSourceLinked: isSourceLinked(grp.valAxisEl, isWorkbook),
      dateAxisEl: dateAxisEl && categoryAxisOf(grp.element, plot, dateAxisEl),
      seriesIndexOffset: series.length,
      priorPoints: totalPoints,
      ...(isCombo && {
        comboMeta: { kind: grp.kind as ChartSeriesKind, axis: grp.axisRole },
      }),
    });
    if (read.kind === "error") {
      return unsupported(explicitTitle, kind, read.reason, read.sourceRange);
    }
    sourceRange = read.sourceRange;
    totalPoints = read.totalPoints;
    if (categories.length === 0 && read.categories.length > 0) categories = read.categories;
    if (dateAxisEl) {
      if (dateSerials.length === 0 && read.dateSerials.length > 0) {
        dateSerials = read.dateSerials;
        categoryFormat = read.categoryFormat;
      } else if (
        read.dateSerials.length > 0 &&
        (read.dateSerials.length !== dateSerials.length ||
          read.dateSerials.some((d, i) => d !== dateSerials[i]))
      ) {
        for (const s of read.series) s.dates = read.dateSerials;
      }
    }
    // A group whose series are all hidden shows no numbers to format the axis by.
    if (read.series.length === 0) continue;
    if (grp.axisRole === "secondary") {
      if (!hasSecondaryFmt) {
        secondaryAxisFormat = read.axisFormat;
        hasSecondaryFmt = true;
      }
    } else if (!hasPrimaryFmt) {
      primaryAxisFormat = read.axisFormat;
      hasPrimaryFmt = true;
    }
    series.push(...read.series);
  }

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

  const dateAxis =
    dateAxisEl && buildDateAxis(dateAxisEl, dateSerials, categories, series, categoryFormat);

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

  const firstGrouping = groups[0]?.grouping ?? "standard";
  const primarySeries = series.filter((s) => s.axis !== "secondary");
  const secondarySeries = series.filter((s) => s.axis === "secondary");
  const primaryStacked = groups.some(
    (g) =>
      g.axisRole === "primary" && (g.grouping === "stacked" || g.grouping === "percentStacked"),
  );
  const validatedPrimary = validateValueAxis(
    readAxisScale(primaryValAxisEl),
    primaryStacked,
    primarySeries,
    isWorkbook,
  );
  if (validatedPrimary.invalid) return unsupported(title, kind, "unsupported-axis", sourceRange);
  const valueAxis = validatedPrimary.scale;

  const secondaryBuilt = buildSecondaryAxis({
    axisEl: secondaryValAxisEl,
    groups,
    series: secondarySeries,
    axisFormat: secondaryAxisFormat,
    context,
    strict: isWorkbook,
  });
  if (!secondaryBuilt.ok) return unsupported(title, kind, "unsupported-axis", sourceRange);
  const secondaryAxis = secondaryBuilt.axis;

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
  const allDirectSer = groups.flatMap((g) => directSeries(g.element));
  const labelEls = [
    ...groups.map((g) => child(g.element, "dLbls")),
    ...allDirectSer.map((ser) => child(ser, "dLbls")),
  ].filter((each): each is XmlElement => each !== undefined);
  const showVal = labelEls.some((each) => child(each, "showVal")?.attrs.val === "1");
  const showPercent = labelEls.some((each) => child(each, "showPercent")?.attrs.val === "1");
  const gridlines = primaryValAxisEl
    ? child(primaryValAxisEl, "majorGridlines") !== undefined
    : false;
  const axisText = textStyle(primaryValAxisEl, context);
  const categoryText = textStyle(categoryAxisEl, context);
  const labelHolder =
    allDirectSer.map((ser) => child(ser, "dLbls")).find((each) => each !== undefined) ??
    groups.map((g) => child(g.element, "dLbls")).find((each) => each !== undefined);
  const labelText = textStyle(labelHolder, context);

  return {
    kind: "chart",
    source: sourceRange,
    data: {
      kind,
      grouping: firstGrouping,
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
      gridColour: lineColour(
        primaryValAxisEl && child(primaryValAxisEl, "majorGridlines"),
        context,
      ),
      axisColour: lineColour(categoryAxisEl, context),
      labelFormat:
        series[0]?.labelFormat ??
        pickLabelFormat({
          label: ownFormat(labelHolder),
          axis: firstGrouping === "percentStacked" ? null : primaryAxisFormat,
        }),
      axisFormat: primaryAxisFormat,
      ...(isWorkbook && { dispBlanksAs }),
      ...(isWorkbook && round && { absRoundSlices: true }),
      ...(valueAxis !== undefined && { valueAxis }),
      ...(secondaryAxis !== undefined && { secondaryAxis }),
      ...(dateAxis !== undefined && { dateAxis }),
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
