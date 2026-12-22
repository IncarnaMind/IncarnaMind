/**
 * Axis and chart-group helpers for DrawingML charts (`officeChart.ts`): validates single and
 * combination chart groups, pairs primary/secondary value axes, and reads `<c:dateAx>` metadata
 * (#2079, #4908). Pure.
 */
import type { ColourContext } from "./drawingml";
import { isDateFormat } from "./numbers";
import type {
  ChartAxisScale,
  ChartData,
  ChartDateAxis,
  ChartSecondaryAxis,
  ChartSeries,
  ChartSeriesKind,
  ChartTimeUnit,
} from "./officeChartTypes";
import {
  boolElementOn,
  directChartGroups,
  isDaySerial,
  lineColour,
  ownFormat,
  textStyle,
} from "./officeChartXml";
import { child, elements, local, type XmlElement } from "./xml";

export const KINDS: Record<string, Exclude<ChartData["kind"], "combo">> = {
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

const COMBO_KINDS: ReadonlySet<string> = new Set<ChartSeriesKind>(["column", "line", "area"]);

export interface ParsedChartGroup {
  element: XmlElement;
  kind: Exclude<ChartData["kind"], "combo">;
  grouping: ChartData["grouping"];
  axisIds: string[];
  valAxisEl: XmlElement | undefined;
  axisRole: "primary" | "secondary";
}

export interface ResolvedPlotAxes {
  groups: ParsedChartGroup[];
  kind: ChartData["kind"];
  primaryValAxisEl: XmlElement | undefined;
  secondaryValAxisEl: XmlElement | undefined;
  categoryAxisEl: XmlElement | undefined;
  /** The category axis when it is a `<c:dateAx>`. */
  dateAxisEl: XmlElement | undefined;
}

export function readAxisScale(axis: XmlElement | undefined): ChartAxisScale | undefined {
  const scaling = axis && child(axis, "scaling");
  if (!scaling) return undefined;
  const minRaw = child(scaling, "min")?.attrs.val;
  const maxRaw = child(scaling, "max")?.attrs.val;
  const logRaw = child(scaling, "logBase")?.attrs.val;
  const reversed = child(scaling, "orientation")?.attrs.val === "maxMin";
  const min = minRaw !== undefined && Number.isFinite(Number(minRaw)) ? Number(minRaw) : undefined;
  const max = maxRaw !== undefined && Number.isFinite(Number(maxRaw)) ? Number(maxRaw) : undefined;
  const logBase =
    logRaw !== undefined && Number.isFinite(Number(logRaw)) ? Number(logRaw) : undefined;
  const majorRaw = Number(child(axis, "majorUnit")?.attrs.val);
  const majorUnit = Number.isFinite(majorRaw) && majorRaw > 0 ? majorRaw : undefined;
  if ([min, max, logBase, majorUnit].every((each) => each === undefined) && !reversed) {
    return undefined;
  }
  return {
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
    ...(reversed && { reversed: true }),
    ...(logBase !== undefined && { logBase }),
    ...(majorUnit !== undefined && { majorUnit }),
  };
}

export function validateValueAxis(
  axis: ChartAxisScale | undefined,
  hasStacked: boolean,
  series: readonly ChartSeries[],
  strict: boolean,
): { scale: ChartAxisScale | undefined; invalid: boolean } {
  let valueAxis = axis;
  if (valueAxis?.logBase !== undefined) {
    const invalidLog =
      valueAxis.logBase <= 1 ||
      hasStacked ||
      (valueAxis.min !== undefined && valueAxis.min <= 0) ||
      series.some((s) => s.values.some((v) => v !== null && v <= 0));
    if (invalidLog) {
      if (strict) return { scale: undefined, invalid: true };
      const { logBase: _drop, ...rest } = valueAxis;
      valueAxis = Object.keys(rest).length > 0 ? rest : undefined;
    }
  }
  if (
    valueAxis?.min !== undefined &&
    valueAxis?.max !== undefined &&
    valueAxis.min >= valueAxis.max
  ) {
    if (strict) return { scale: undefined, invalid: true };
    const { min: _min, max: _max, ...rest } = valueAxis;
    valueAxis = Object.keys(rest).length > 0 ? rest : undefined;
  }
  return { scale: valueAxis, invalid: false };
}

const isDeleted = (axis: XmlElement | undefined): boolean =>
  boolElementOn(axis && child(axis, "delete"));

function groupKindOf(group: XmlElement): Exclude<ChartData["kind"], "combo"> | null {
  let kind = KINDS[local(group.name)];
  if (!kind) return null;
  if (kind === "column" && child(group, "barDir")?.attrs.val === "bar") kind = "bar";
  return kind;
}

function groupingOf(
  group: XmlElement,
  kind: Exclude<ChartData["kind"], "combo">,
): ChartData["grouping"] {
  const groupingValue = child(group, "grouping")?.attrs.val;
  if (groupingValue === "stacked" || groupingValue === "percentStacked") return groupingValue;
  return kind === "column" || kind === "bar" ? "clustered" : "standard";
}

function axisIdsOf(group: XmlElement): string[] {
  return elements(group)
    .filter((each) => local(each.name) === "axId")
    .map((each) => each.attrs.val ?? "")
    .filter((id) => id !== "");
}

/**
 * Validates every chart group in `plot` under one rule for slides and workbooks (#4908):
 * single-group drawable charts, or combinations of column, line and area with at most two value
 * axes. Any undrawable group or third value axis returns `{ error }` so nothing is drawn partial.
 */
export function resolvePlotAxes(
  plot: XmlElement,
):
  | { ok: true; resolved: ResolvedPlotAxes }
  | { ok: false; reason: "unsupported-kind" | "unsupported-axis" } {
  const rawGroups = directChartGroups(plot);
  if (rawGroups.length === 0) return { ok: false, reason: "unsupported-kind" };

  const parsed: {
    element: XmlElement;
    kind: Exclude<ChartData["kind"], "combo">;
    grouping: ChartData["grouping"];
    axisIds: string[];
  }[] = [];
  for (const element of rawGroups) {
    const kind = groupKindOf(element);
    if (!kind) return { ok: false, reason: "unsupported-kind" };
    if (rawGroups.length > 1 && !COMBO_KINDS.has(kind)) {
      return { ok: false, reason: "unsupported-kind" };
    }
    parsed.push({
      element,
      kind,
      grouping: groupingOf(element, kind),
      axisIds: axisIdsOf(element),
    });
  }

  const valAxes = elements(plot).filter((each) => local(each.name) === "valAx");
  const isCombo = parsed.length > 1;
  const firstKind = parsed[0]?.kind ?? "column";
  const round = firstKind === "pie" || firstKind === "doughnut";
  if (!round && valAxes.length > 2) return { ok: false, reason: "unsupported-axis" };

  const matchedValAxes = parsed.map((group, index) => {
    if (round) return undefined;
    const byId = valAxes.find((ax) => {
      const id = child(ax, "axId")?.attrs.val ?? "";
      return id !== "" && group.axisIds.includes(id);
    });
    if (byId) return byId;
    return valAxes[index] ?? valAxes[0];
  });

  const distinctValAxes: XmlElement[] = [];
  for (const ax of matchedValAxes) {
    if (ax && !distinctValAxes.includes(ax)) distinctValAxes.push(ax);
  }
  if (distinctValAxes.length > 2) return { ok: false, reason: "unsupported-axis" };

  let primaryValAxisEl: XmlElement | undefined = distinctValAxes[0];
  let secondaryValAxisEl: XmlElement | undefined = distinctValAxes[1];
  if (primaryValAxisEl && secondaryValAxisEl) {
    const pos0 = child(primaryValAxisEl, "axPos")?.attrs.val;
    const pos1 = child(secondaryValAxisEl, "axPos")?.attrs.val;
    if (pos0 === "r" && pos1 === "l") {
      [primaryValAxisEl, secondaryValAxisEl] = [secondaryValAxisEl, primaryValAxisEl];
    }
  }

  // Excel draws the series of a second axis the file deletes on the first one's scale (#4925).
  if (isDeleted(secondaryValAxisEl)) secondaryValAxisEl = undefined;

  const groups: ParsedChartGroup[] = parsed.map((group, index) => {
    const own = matchedValAxes[index];
    const valAxisEl = own === secondaryValAxisEl ? own : primaryValAxisEl;
    const axisRole: "primary" | "secondary" =
      secondaryValAxisEl !== undefined && valAxisEl === secondaryValAxisEl
        ? "secondary"
        : "primary";
    return { ...group, valAxisEl, axisRole };
  });

  const catAxes = elements(plot).filter(
    (each) => local(each.name) === "catAx" || local(each.name) === "dateAx",
  );
  const visibleCatAxes = catAxes.filter((ax) => !isDeleted(ax));
  const primaryGroup = groups.find((g) => g.axisRole === "primary") ?? groups[0];
  const primaryAxisIds = primaryGroup?.axisIds ?? [];
  const pickCatAxis = (pool: readonly XmlElement[]) =>
    pool.find((ax) => {
      const id = child(ax, "axId")?.attrs.val ?? "";
      return id !== "" && primaryAxisIds.includes(id);
    }) ?? pool[0];
  const categoryAxisEl = pickCatAxis(visibleCatAxes) ?? pickCatAxis(catAxes);
  const dateAxisEl =
    categoryAxisEl && local(categoryAxisEl.name) === "dateAx" ? categoryAxisEl : undefined;

  return {
    ok: true,
    resolved: {
      groups,
      kind: isCombo ? "combo" : firstKind,
      primaryValAxisEl,
      secondaryValAxisEl,
      categoryAxisEl,
      dateAxisEl,
    },
  };
}

const parseTimeUnit = (raw: string | undefined): ChartTimeUnit | undefined =>
  raw === "days" || raw === "months" || raw === "years" ? raw : undefined;

/**
 * Builds `ChartDateAxis` when every category has a date; undefined, so that all of them are drawn
 * in order, when one has a value or a label but no date. A row with none of the three is no point.
 */
export function buildDateAxis(
  axisEl: XmlElement,
  dates: (number | null)[],
  categories: readonly string[],
  series: readonly ChartSeries[],
  categoryFormat: string | null,
): ChartDateAxis | undefined {
  const placed = series.every((each) => {
    const own = each.dates ?? dates;
    return each.values.every((value, at) => (own[at] ?? null) !== null || value === null);
  });
  const labelled = dates.every((date, at) => date !== null || !categories[at]?.trim());
  if (!placed || !labelled || !dates.some((date) => date !== null)) return undefined;
  const scale = readAxisScale(axisEl);
  const format =
    [ownFormat(axisEl), categoryFormat, child(axisEl, "numFmt")?.attrs.formatCode].find(
      (code) => code && isDateFormat(code),
    ) ?? null;
  const baseUnit = parseTimeUnit(child(axisEl, "baseTimeUnit")?.attrs.val);
  const majorRaw = Number(child(axisEl, "majorUnit")?.attrs.val);
  const majorUnit = Number.isFinite(majorRaw) && majorRaw > 0 ? majorRaw : undefined;
  const majorTimeUnit = parseTimeUnit(child(axisEl, "majorTimeUnit")?.attrs.val);
  return {
    dates,
    ...(scale?.min !== undefined && isDaySerial(scale.min) && { min: scale.min }),
    ...(scale?.max !== undefined && isDaySerial(scale.max) && { max: scale.max }),
    format,
    ...(baseUnit !== undefined && { baseUnit }),
    ...(majorUnit !== undefined && { majorUnit }),
    ...(majorTimeUnit !== undefined && { majorTimeUnit }),
  };
}

/** Validates and builds `ChartSecondaryAxis` when a chart uses a right-hand value axis (#4908). */
export function buildSecondaryAxis(input: {
  axisEl: XmlElement | undefined;
  groups: readonly ParsedChartGroup[];
  series: readonly ChartSeries[];
  axisFormat: string | null;
  context: ColourContext;
  strict: boolean;
}): { ok: true; axis: ChartSecondaryAxis | undefined } | { ok: false } {
  const { axisEl, groups, series, axisFormat, context, strict } = input;
  if (!axisEl || series.length === 0) return { ok: true, axis: undefined };
  const secGroups = groups.filter((g) => g.axisRole === "secondary");
  const secStacked = secGroups.some(
    (g) => g.grouping === "stacked" || g.grouping === "percentStacked",
  );
  const validated = validateValueAxis(readAxisScale(axisEl), secStacked, series, strict);
  if (validated.invalid) return { ok: false };
  const secText = textStyle(axisEl, context);
  const secPercent = secGroups.every((g) => g.grouping === "percentStacked");
  const axisCol = lineColour(axisEl, context);
  return {
    ok: true,
    axis: {
      ...(validated.scale !== undefined && { scale: validated.scale }),
      axisFormat,
      ...(secPercent && { percentStacked: true }),
      ...(child(axisEl, "majorGridlines") !== undefined && { gridlines: true }),
      ...(secText.colour !== null && { textColour: secText.colour }),
      ...(secText.size !== null && { textSize: secText.size }),
      ...(axisCol !== null && { axisColour: axisCol }),
    },
  };
}

/** Whether an axis' `<c:numFmt>` links back to cell formats (true by default for workbooks). */
export function isSourceLinked(axisEl: XmlElement | undefined, hasResolver: boolean): boolean {
  const numFmt = axisEl ? child(axisEl, "numFmt") : undefined;
  return numFmt === undefined ? hasResolver : numFmt.attrs.sourceLinked === "1";
}

/** Whether data labels are enabled for one series, honouring series-level over group-level flags. */
export function seriesShowsDataLabels(ser: XmlElement, group: XmlElement): boolean {
  const serDLbls = child(ser, "dLbls");
  const groupDLbls = child(group, "dLbls");
  const flagOf = (tag: "showVal" | "showPercent"): boolean => {
    const serFlag = serDLbls && child(serDLbls, tag);
    if (serFlag) return boolElementOn(serFlag);
    return groupDLbls ? boolElementOn(child(groupDLbls, tag)) : false;
  };
  return flagOf("showVal") || flagOf("showPercent");
}
