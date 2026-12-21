import { cloneElement, type ReactElement, type ReactNode } from "react";
import type { ChartData, ChartSeries } from "../../../../core/documents/formats/officeChart";
import { chartTextWidth, fitLabel, planCategoryLabels } from "./chartLabels";
import { axisScaleFor, formatPercentFraction } from "./chartScale";

/** How a chart's text and lines look: the file's own sizes, colours and number formats, else Office's. */
export interface ChartStyle {
  size: number;
  colour: string;
  labelSize: number;
  labelColour: string;
  grid: string;
  axis: string;
  label(value: number, series: ChartSeries, at: number): string;
  tick(value: number): string;
}

export interface ChartArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function axisChart(
  chart: ChartData,
  area: ChartArea,
  style: ChartStyle,
  clipId: string,
): ReactNode {
  const horizontal = chart.kind === "bar";
  const stacked = chart.grouping === "stacked" || chart.grouping === "percentStacked";
  const percent = chart.grouping === "percentStacked";
  const count = chart.categories.length;
  if (count === 0) return null;
  const blanks = chart.dispBlanksAs;
  const totals = chart.categories.map((_, at) =>
    chart.series.reduce((sum, series) => sum + Math.abs(series.values[at] ?? 0), 0),
  );
  const rawAt = (series: number, at: number): number | null => {
    const raw = chart.series[series]?.values[at] ?? null;
    if (raw === null) return blanks === "zero" || blanks === undefined ? 0 : null;
    return percent ? (totals[at] ? raw / (totals[at] as number) : 0) : raw;
  };
  const valueAt = (series: number, at: number): number => rawAt(series, at) ?? 0;

  const isLog = chart.valueAxis?.logBase !== undefined && chart.valueAxis.logBase > 1;
  let lowest = isLog ? Number.POSITIVE_INFINITY : 0;
  let highest = isLog ? 0 : 0;
  for (let at = 0; at < count; at++) {
    if (stacked) {
      let positive = 0;
      let negative = 0;
      chart.series.forEach((_, s) => {
        const value = valueAt(s, at);
        if (value >= 0) positive += value;
        else negative += value;
      });
      highest = Math.max(highest, positive);
      lowest = Math.min(lowest, negative);
    } else {
      chart.series.forEach((_, s) => {
        const value = rawAt(s, at);
        if (value === null) return;
        highest = Math.max(highest, value);
        lowest = Math.min(lowest, value);
      });
    }
  }
  if (!Number.isFinite(lowest)) lowest = 0;
  const scale = axisScaleFor(lowest, highest, chart.valueAxis, chart.axisFormat, percent);
  const ticks = scale.ticks;
  const tickLabels = ticks.map((value) =>
    percent
      ? chart.axisFormat
        ? style.tick(value)
        : formatPercentFraction(value)
      : style.tick(value),
  );

  const valueLabelWidth =
    Math.max(...tickLabels.map((label) => chartTextWidth(label, style.size))) + 8;
  const totalWidth = area.right - area.left;
  const maxHorizontalCategoryWidth = Math.max(48, totalWidth - Math.min(96, totalWidth * 0.35) - 4);
  const categoryLabelWidth = Math.min(
    maxHorizontalCategoryWidth,
    Math.max(...chart.categories.map((label) => chartTextWidth(label, style.size))) + 8,
  );
  const plot = {
    left: area.left + (horizontal ? categoryLabelWidth : valueLabelWidth),
    right: area.right - 4,
    top: area.top + 4,
    bottom: area.bottom - style.size * 1.6,
  };
  if (plot.right - plot.left < 10 || plot.bottom - plot.top < 10) return null;

  const valReversed = chart.valueAxis?.reversed === true;
  const catReversed = chart.categoryReversed === true;
  const fracOf = (value: number): number => {
    if (scale.logBase !== undefined) {
      const logMin = Math.log(Math.max(scale.min, 1e-12));
      const logMax = Math.log(Math.max(scale.max, scale.min * 1.001));
      const logVal = Math.log(Math.max(value, 1e-12));
      const raw = (logVal - logMin) / (logMax - logMin || 1);
      return valReversed ? 1 - raw : raw;
    }
    const raw = (value - scale.min) / (scale.max - scale.min || 1);
    return valReversed ? 1 - raw : raw;
  };
  const valuePos = (value: number) =>
    horizontal
      ? plot.left + fracOf(value) * (plot.right - plot.left)
      : plot.bottom - fracOf(value) * (plot.bottom - plot.top);

  const bandSize = (horizontal ? plot.bottom - plot.top : plot.right - plot.left) / count;
  // Office draws a bar chart's first category at the bottom unless categoryReversed flips it.
  const bandStart = (at: number) => {
    const idx = catReversed ? count - 1 - at : at;
    return horizontal ? plot.bottom - (idx + 1) * bandSize : plot.left + idx * bandSize;
  };
  const baseline =
    scale.logBase !== undefined ? scale.min : Math.max(scale.min, Math.min(scale.max, 0));
  const zero = valuePos(baseline);

  const parts: ReactElement[] = [];
  const push = (node: ReactElement) => parts.push(cloneElement(node, { key: parts.length }));
  const plotted: ReactElement[] = [];
  const pushPlot = (node: ReactElement) =>
    plotted.push(cloneElement(node, { key: plotted.length }));
  const dataLabels: ReactElement[] = [];
  const pushLabel = (node: ReactElement) =>
    dataLabels.push(cloneElement(node, { key: dataLabels.length }));

  push(
    <defs>
      <clipPath id={clipId}>
        <rect
          x={plot.left}
          y={plot.top}
          width={plot.right - plot.left}
          height={plot.bottom - plot.top}
        />
      </clipPath>
    </defs>,
  );
  ticks.forEach((value, at) => {
    const position = valuePos(value);
    if (chart.gridlines || value === 0) {
      push(
        horizontal ? (
          <line
            x1={position}
            x2={position}
            y1={plot.top}
            y2={plot.bottom}
            stroke={style.grid}
            strokeWidth={1}
          />
        ) : (
          <line
            x1={plot.left}
            x2={plot.right}
            y1={position}
            y2={position}
            stroke={style.grid}
            strokeWidth={1}
          />
        ),
      );
    }
    push(
      horizontal ? (
        <text
          x={position}
          y={plot.bottom + style.size * 1.3}
          textAnchor="middle"
          fontSize={style.size}
          fill={style.colour}
        >
          {tickLabels[at]}
        </text>
      ) : (
        <text
          x={plot.left - 6}
          y={position + style.size / 3}
          textAnchor="end"
          fontSize={style.size}
          fill={style.colour}
        >
          {tickLabels[at]}
        </text>
      ),
    );
  });

  const labelPlan = planCategoryLabels(
    chart.categories,
    horizontal,
    bandSize,
    horizontal ? plot.bottom - plot.top : plot.right - plot.left,
    categoryLabelWidth,
    style.size,
    chart.categoryLabelSkip,
    horizontal
      ? undefined
      : { plotLeft: plot.left, areaLeft: area.left, areaRight: area.right, reversed: catReversed },
  );
  for (let at = 0; at < count; at += labelPlan.step) {
    const label = chart.categories[at] ?? "";
    const middle = bandStart(at) + bandSize / 2;
    const budget = labelPlan.maxWidthFor ? labelPlan.maxWidthFor(at) : labelPlan.maxWidth;
    const shown = fitLabel(label, budget, style.size);
    const halfWidth = chartTextWidth(shown, style.size) / 2;
    push(
      horizontal ? (
        <text
          x={plot.left - 6}
          y={middle + style.size / 3}
          textAnchor="end"
          fontSize={style.size}
          fill={style.colour}
        >
          {shown}
        </text>
      ) : (
        <text
          x={Math.max(area.left + halfWidth, Math.min(middle, area.right - halfWidth))}
          y={plot.bottom + style.size * 1.3}
          textAnchor="middle"
          fontSize={style.size}
          fill={style.colour}
        >
          {shown}
        </text>
      ),
    );
  }

  push(
    horizontal ? (
      <line
        x1={zero}
        x2={zero}
        y1={plot.top}
        y2={plot.bottom}
        stroke={style.axis}
        strokeWidth={1}
      />
    ) : (
      <line
        x1={plot.left}
        x2={plot.right}
        y1={zero}
        y2={zero}
        stroke={style.axis}
        strokeWidth={1}
      />
    ),
  );

  const inScaleRange = (v: number) => v >= scale.min - 1e-9 && v <= scale.max + 1e-9;

  if (chart.kind === "column" || chart.kind === "bar") {
    const seriesCount = chart.series.length;
    const barSize = stacked ? bandSize / 2.5 : bandSize / (seriesCount + 1.5);
    const stacks = chart.categories.map(() => ({ positive: 0, negative: 0 }));
    chart.series.forEach((series, s) => {
      chart.categories.forEach((_, at) => {
        const raw = rawAt(s, at);
        if (raw === null && !stacked) return;
        const value = raw ?? 0;
        let from = baseline;
        let to = value;
        if (stacked) {
          const stack = stacks[at] as { positive: number; negative: number };
          from = value >= 0 ? stack.positive : stack.negative;
          to = from + value;
          if (value >= 0) stack.positive = to;
          else stack.negative = to;
        }
        const offset = stacked
          ? (bandSize - barSize) / 2
          : (bandSize - barSize * seriesCount) / 2 +
            (horizontal ? seriesCount - 1 - s : s) * barSize;
        const a = valuePos(from);
        const b = valuePos(to);
        const fill = series.pointColours[at] ?? series.colour;
        const along = bandStart(at) + offset;
        const pLo = horizontal
          ? Math.max(plot.left, Math.min(a, b))
          : Math.max(plot.top, Math.min(a, b));
        const pHi = horizontal
          ? Math.min(plot.right, Math.max(a, b))
          : Math.min(plot.bottom, Math.max(a, b));
        const rect = horizontal
          ? { x: pLo, y: along, width: pHi - pLo, height: barSize }
          : { x: along, y: pLo, width: barSize, height: pHi - pLo };
        if (pHi > pLo) pushPlot(<rect {...rect} fill={fill} />);
        if (chart.dataLabels && series.values[at] !== null && inScaleRange(to)) {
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
      });
    });
  } else {
    const running = chart.categories.map(() => 0);
    chart.series.forEach((series, s) => {
      const segments: [number, number, number, number][][] = [];
      let current: [number, number, number, number][] = [];
      chart.categories.forEach((_, at) => {
        const raw = rawAt(s, at);
        if (raw === null && !stacked) {
          if (blanks === "gap") {
            if (current.length > 0) {
              segments.push(current);
              current = [];
            }
          }
          // When dispBlanksAs === "span", skip the null and keep the same segment so the line spans across it.
          return;
        }
        const value = raw ?? 0;
        const level = stacked ? (running[at] as number) + value : value;
        if (stacked) running[at] = level;
        current.push([bandStart(at) + bandSize / 2, valuePos(level), at, level]);
      });
      if (current.length > 0) segments.push(current);

      for (const points of segments) {
        const line = points.map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x} ${y}`).join(" ");
        if (chart.kind === "area") {
          const first = points[0];
          const last = points[points.length - 1];
          if (first && last) {
            pushPlot(
              <path
                d={`${line} L${last[0]} ${zero} L${first[0]} ${zero} Z`}
                fill={series.colour}
                fillOpacity={0.85}
              />,
            );
          }
        } else {
          if (points.length > 1) {
            pushPlot(
              <path
                d={line}
                fill="none"
                stroke={series.colour}
                strokeWidth={3}
                strokeLinejoin="round"
              />,
            );
          }
          const drawDots = series.markers !== false && (bandSize >= 10 || points.length === 1);
          if (drawDots) {
            for (const [x, y] of points) {
              if (
                x >= plot.left - 0.5 &&
                x <= plot.right + 0.5 &&
                y >= plot.top - 0.5 &&
                y <= plot.bottom + 0.5
              ) {
                pushPlot(<circle cx={x} cy={y} r={3.5} fill={series.colour} />);
              }
            }
          }
        }
        if (chart.dataLabels) {
          for (const [x, y, at, level] of points) {
            if (!inScaleRange(level)) continue;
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
    });
  }
  push(<g clipPath={`url(#${clipId})`}>{plotted}</g>);
  if (dataLabels.length > 0) push(<g>{dataLabels}</g>);
  return <g>{parts}</g>;
}
