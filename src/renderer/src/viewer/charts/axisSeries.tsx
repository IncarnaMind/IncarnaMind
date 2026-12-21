/**
 * Series-layer rendering for `axisChart` (#2079, #4908): draws areas, columns/bars, and lines
 * in painter's order, measuring each series against its own value axis (primary or secondary) and
 * placing points on either categorical bands or a proportional `<c:dateAx>` time axis.
 */
import { cloneElement, type ReactElement } from "react";
import type { ChartData, ChartSeries } from "../../../../core/documents/formats/officeChart";
import type { AxisTicks } from "./chartScale";
import type { DateAxisLayout } from "./dateAxis";

export type PlotSeriesKind = "column" | "bar" | "line" | "area";

export interface AxisSeriesEntry {
  series: ChartSeries;
  seriesIndex: number;
  kind: PlotSeriesKind;
  grouping: ChartData["grouping"];
  axis: "primary" | "secondary";
  dataLabels: boolean;
}

export interface ValueAxisGeometry {
  scale: AxisTicks;
  baseline: number;
  zero: number;
  valuePos(value: number): number;
  inScaleRange(value: number): boolean;
}

export interface SeriesPlotStyle {
  labelSize: number;
  labelColour: string;
  label(value: number, series: ChartSeries, at: number): string;
}

export interface PlotBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function effectiveSeriesKind(chart: ChartData, series: ChartSeries): PlotSeriesKind {
  if (series.kind) return series.kind;
  return chart.kind === "bar" || chart.kind === "line" || chart.kind === "area"
    ? chart.kind
    : "column";
}

export function effectiveSeriesGrouping(
  chart: ChartData,
  series: ChartSeries,
): ChartData["grouping"] {
  return series.grouping ?? chart.grouping;
}

/** Computes per-category stack totals for each `(kind, axis, percentStacked)` group. */
export function buildPercentTotals(
  entries: readonly AxisSeriesEntry[],
  count: number,
): Map<string, number[]> {
  const totals = new Map<string, number[]>();
  for (const entry of entries) {
    if (entry.grouping !== "percentStacked") continue;
    const key = `${entry.kind}:${entry.axis}`;
    const arr = totals.get(key) ?? Array.from({ length: count }, () => 0);
    for (let at = 0; at < count; at++) {
      arr[at] = (arr[at] ?? 0) + Math.abs(entry.series.values[at] ?? 0);
    }
    totals.set(key, arr);
  }
  return totals;
}

export function seriesValueAt(
  entry: AxisSeriesEntry,
  at: number,
  blanks: ChartData["dispBlanksAs"],
  percentTotals: ReadonlyMap<string, number[]>,
): number | null {
  const raw = entry.series.values[at] ?? null;
  if (raw === null) return blanks === "zero" || blanks === undefined ? 0 : null;
  if (entry.grouping === "percentStacked") {
    const total = percentTotals.get(`${entry.kind}:${entry.axis}`)?.[at] ?? 0;
    return total ? raw / total : 0;
  }
  return raw;
}

function orderedIndicesFor(
  series: ChartSeries,
  count: number,
  dateLayout: DateAxisLayout | null,
  defaultDates: readonly (number | null)[] | undefined,
): number[] {
  if (!dateLayout) return Array.from({ length: count }, (_, i) => i);
  if (!series.dates) return dateLayout.orderedIndices;
  return series.dates
    .map((d, index) => ({ d: d ?? defaultDates?.[index] ?? null, index }))
    .filter(
      (item): item is { d: number; index: number } => item.d !== null && Number.isFinite(item.d),
    )
    .sort((a, b) => a.d - b.d || a.index - b.index)
    .map((item) => item.index);
}

/** Draws all series layers (areas -> columns/bars -> lines) and returns clipped marks + data labels. */
export function plotAxisSeries(input: {
  chart: ChartData;
  entries: readonly AxisSeriesEntry[];
  count: number;
  horizontal: boolean;
  plot: PlotBox;
  bandSize: number;
  bandStart(at: number): number;
  dateLayout: DateAxisLayout | null;
  primaryAxis: ValueAxisGeometry;
  secondaryAxis: ValueAxisGeometry | null;
  percentTotals: ReadonlyMap<string, number[]>;
  style: SeriesPlotStyle;
}): { plotted: ReactElement[]; dataLabels: ReactElement[] } {
  const {
    chart,
    entries,
    count,
    horizontal,
    plot,
    bandSize,
    bandStart,
    dateLayout,
    primaryAxis,
    secondaryAxis,
    percentTotals,
    style,
  } = input;
  const blanks = chart.dispBlanksAs;
  const axisFor = (entry: AxisSeriesEntry): ValueAxisGeometry =>
    entry.axis === "secondary" && secondaryAxis ? secondaryAxis : primaryAxis;

  const plotted: ReactElement[] = [];
  const pushPlot = (node: ReactElement) =>
    plotted.push(cloneElement(node, { key: plotted.length }));
  const dataLabels: ReactElement[] = [];
  const pushLabel = (node: ReactElement) =>
    dataLabels.push(cloneElement(node, { key: dataLabels.length }));

  const pointCenter = (series: ChartSeries, at: number): number | null => {
    if (!dateLayout) return bandStart(at) + bandSize / 2;
    const serial = series.dates?.[at] ?? chart.dateAxis?.dates[at] ?? null;
    if (serial === null || !Number.isFinite(serial)) return null;
    return dateLayout.posForDate(serial);
  };

  // Layer 1: Areas
  const areaEntries = entries.filter((e) => e.kind === "area");
  const areaRunning = new Map<string, number[]>();
  for (const entry of areaEntries) {
    const { series } = entry;
    const geom = axisFor(entry);
    const stacked = entry.grouping === "stacked" || entry.grouping === "percentStacked";
    const stackKey = `area:${entry.axis}`;
    const running = stacked
      ? (areaRunning.get(stackKey) ?? Array.from({ length: count }, () => 0))
      : null;
    if (running) areaRunning.set(stackKey, running);
    const indices = orderedIndicesFor(series, count, dateLayout, chart.dateAxis?.dates);
    const segments: [number, number, number, number][][] = [];
    let current: [number, number, number, number][] = [];
    for (const at of indices) {
      const center = pointCenter(series, at);
      if (center === null) continue;
      const raw = seriesValueAt(entry, at, blanks, percentTotals);
      if (raw === null && !stacked) {
        if (blanks === "gap" && current.length > 0) {
          segments.push(current);
          current = [];
        }
        continue;
      }
      const value = raw ?? 0;
      const level = running ? (running[at] ?? 0) + value : value;
      if (running) running[at] = level;
      current.push([center, geom.valuePos(level), at, level]);
    }
    if (current.length > 0) segments.push(current);
    for (const points of segments) {
      const line = points.map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x} ${y}`).join(" ");
      const first = points[0];
      const last = points[points.length - 1];
      if (first && last) {
        pushPlot(
          <path
            d={`${line} L${last[0]} ${geom.zero} L${first[0]} ${geom.zero} Z`}
            fill={series.colour}
            fillOpacity={0.85}
            data-series-kind="area"
            data-axis={entry.axis}
          />,
        );
      }
      if (entry.dataLabels) {
        for (const [x, y, at, level] of points) {
          if (!geom.inScaleRange(level)) continue;
          pushLabel(
            <text
              x={x}
              y={y - 8}
              textAnchor="middle"
              fontSize={style.labelSize}
              fill={style.labelColour}
            >
              {style.label(series.values[at] ?? 0, series, at)}
            </text>,
          );
        }
      }
    }
  }

  // Layer 2: Columns / Bars
  const barEntries = entries.filter((e) => e.kind === "column" || e.kind === "bar");
  if (barEntries.length > 0) {
    const allStacked = barEntries.every(
      (e) => e.grouping === "stacked" || e.grouping === "percentStacked",
    );
    const barCount = barEntries.length;
    const barSize = dateLayout
      ? dateLayout.barWidthFor(barCount, allStacked)
      : allStacked
        ? bandSize / 2.5
        : bandSize / (barCount + 1.5);
    const stacks = new Map<string, { positive: number; negative: number }[]>();
    barEntries.forEach((entry, colSlot) => {
      const { series } = entry;
      const geom = axisFor(entry);
      const stacked = entry.grouping === "stacked" || entry.grouping === "percentStacked";
      const stackKey = `${entry.kind}:${entry.axis}`;
      const stackArr = stacked
        ? (stacks.get(stackKey) ??
          Array.from({ length: count }, () => ({ positive: 0, negative: 0 })))
        : null;
      if (stackArr) stacks.set(stackKey, stackArr);

      for (let at = 0; at < count; at++) {
        const center = pointCenter(series, at);
        if (center === null) continue;
        const raw = seriesValueAt(entry, at, blanks, percentTotals);
        if (raw === null && !stacked) continue;
        const value = raw ?? 0;
        let from = geom.baseline;
        let to = value;
        if (stackArr) {
          const stack = stackArr[at] as { positive: number; negative: number };
          from = value >= 0 ? stack.positive : stack.negative;
          to = from + value;
          if (value >= 0) stack.positive = to;
          else stack.negative = to;
        }
        const along = allStacked
          ? center - barSize / 2
          : center -
            (barSize * barCount) / 2 +
            (horizontal ? barCount - 1 - colSlot : colSlot) * barSize;
        const a = geom.valuePos(from);
        const b = geom.valuePos(to);
        const fill = series.pointColours[at] ?? series.colour;
        const pLo = horizontal
          ? Math.max(plot.left, Math.min(a, b))
          : Math.max(plot.top, Math.min(a, b));
        const pHi = horizontal
          ? Math.min(plot.right, Math.max(a, b))
          : Math.min(plot.bottom, Math.max(a, b));
        const rect = horizontal
          ? { x: pLo, y: along, width: pHi - pLo, height: barSize }
          : { x: along, y: pLo, width: barSize, height: pHi - pLo };
        if (pHi > pLo) {
          pushPlot(
            <rect {...rect} fill={fill} data-series-kind={entry.kind} data-axis={entry.axis} />,
          );
        }
        if (entry.dataLabels && series.values[at] !== null && geom.inScaleRange(to)) {
          pushLabel(
            horizontal ? (
              <text
                x={pHi + 4}
                y={along + barSize / 2 + style.labelSize / 3}
                fontSize={style.labelSize}
                fill={style.labelColour}
              >
                {style.label(series.values[at] ?? 0, series, at)}
              </text>
            ) : (
              <text
                x={along + barSize / 2}
                y={pLo - 4}
                textAnchor="middle"
                fontSize={style.labelSize}
                fill={style.labelColour}
              >
                {style.label(series.values[at] ?? 0, series, at)}
              </text>
            ),
          );
        }
      }
    });
  }

  // Layer 3: Lines (drawn on top of areas and columns so combo lines stay visible)
  const lineEntries = entries.filter((e) => e.kind === "line");
  const lineRunning = new Map<string, number[]>();
  for (const entry of lineEntries) {
    const { series } = entry;
    const geom = axisFor(entry);
    const stacked = entry.grouping === "stacked" || entry.grouping === "percentStacked";
    const stackKey = `line:${entry.axis}`;
    const running = stacked
      ? (lineRunning.get(stackKey) ?? Array.from({ length: count }, () => 0))
      : null;
    if (running) lineRunning.set(stackKey, running);
    const indices = orderedIndicesFor(series, count, dateLayout, chart.dateAxis?.dates);
    const segments: [number, number, number, number][][] = [];
    let current: [number, number, number, number][] = [];
    for (const at of indices) {
      const center = pointCenter(series, at);
      if (center === null) continue;
      const raw = seriesValueAt(entry, at, blanks, percentTotals);
      if (raw === null && !stacked) {
        if (blanks === "gap" && current.length > 0) {
          segments.push(current);
          current = [];
        }
        continue;
      }
      const value = raw ?? 0;
      const level = running ? (running[at] ?? 0) + value : value;
      if (running) running[at] = level;
      current.push([center, geom.valuePos(level), at, level]);
    }
    if (current.length > 0) segments.push(current);
    for (const points of segments) {
      const line = points.map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x} ${y}`).join(" ");
      if (points.length > 1) {
        pushPlot(
          <path
            d={line}
            fill="none"
            stroke={series.colour}
            strokeWidth={3}
            strokeLinejoin="round"
            data-series-kind="line"
            data-axis={entry.axis}
          />,
        );
      }
      const stepWidth = dateLayout ? dateLayout.stepPx : bandSize;
      const drawDots =
        series.markers !== false &&
        (stepWidth >= 10 || points.length === 1 || (dateLayout !== null && points.length <= 12));
      if (drawDots) {
        for (const [x, y] of points) {
          if (
            x >= plot.left - 0.5 &&
            x <= plot.right + 0.5 &&
            y >= plot.top - 0.5 &&
            y <= plot.bottom + 0.5
          ) {
            pushPlot(
              <circle
                cx={x}
                cy={y}
                r={3.5}
                fill={series.colour}
                data-series-kind="line"
                data-axis={entry.axis}
              />,
            );
          }
        }
      }
      if (entry.dataLabels) {
        for (const [x, y, at, level] of points) {
          if (!geom.inScaleRange(level)) continue;
          pushLabel(
            <text
              x={x}
              y={y - 8}
              textAnchor="middle"
              fontSize={style.labelSize}
              fill={style.labelColour}
            >
              {style.label(series.values[at] ?? 0, series, at)}
            </text>,
          );
        }
      }
    }
  }

  return { plotted, dataLabels };
}
