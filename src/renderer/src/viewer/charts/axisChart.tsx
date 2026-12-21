import { cloneElement, type ReactElement, type ReactNode } from "react";
import type { ChartData } from "../../../../core/documents/formats/officeChart";
import { axisScaleFor } from "./chartScale";

/** How a chart's text and lines look: the file's own sizes, colours and number formats, else Office's. */
export interface ChartStyle {
  size: number;
  colour: string;
  labelSize: number;
  labelColour: string;
  grid: string;
  axis: string;
  label(value: number): string;
  tick(value: number): string;
}

export interface ChartArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Roughly how wide a label is, for the space it takes: a chart isn't measured. */
export const chartTextWidth = (text: string, size: number) => text.length * size * 0.55;

function fitLabel(text: string, maxWidth: number, size: number): string {
  if (chartTextWidth(text, size) <= maxWidth) return text;
  const maxChars = Math.max(2, Math.floor(maxWidth / (size * 0.55)) - 1);
  return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;
}

export function axisChart(chart: ChartData, area: ChartArea, style: ChartStyle): ReactNode {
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
    return percent ? (totals[at] ? (raw / (totals[at] as number)) * 100 : 0) : raw;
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
  const scale = axisScaleFor(lowest, highest, chart.valueAxis);
  const ticks = scale.ticks;
  const tickLabels = ticks.map((value) => (percent ? `${style.tick(value)}%` : style.tick(value)));

  const valueLabelWidth =
    Math.max(...tickLabels.map((label) => chartTextWidth(label, style.size))) + 8;
  const maxHorizontalCategoryWidth = Math.max(48, (area.right - area.left) * 0.38);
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

  const maxCategoryWidth = horizontal ? categoryLabelWidth - 8 : Math.max(24, bandSize - 6);
  chart.categories.forEach((label, at) => {
    const middle = bandStart(at) + bandSize / 2;
    const shown = fitLabel(label, maxCategoryWidth, style.size);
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
          x={middle}
          y={plot.bottom + style.size * 1.3}
          textAnchor="middle"
          fontSize={style.size}
          fill={style.colour}
        >
          {shown}
        </text>
      ),
    );
  });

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
        const rect = horizontal
          ? { x: Math.min(a, b), y: along, width: Math.abs(b - a), height: barSize }
          : { x: along, y: Math.min(a, b), width: barSize, height: Math.abs(b - a) };
        push(<rect {...rect} fill={fill} />);
        if (chart.dataLabels && series.values[at] !== null) {
          push(
            horizontal ? (
              <text
                x={Math.max(a, b) + 4}
                y={along + barSize / 2 + style.labelSize / 3}
                fontSize={style.labelSize}
                fill={style.labelColour}
              >
                {style.label(series.values[at] ?? 0)}
              </text>
            ) : (
              <text
                x={along + barSize / 2}
                y={Math.min(a, b) - 4}
                textAnchor="middle"
                fontSize={style.labelSize}
                fill={style.labelColour}
              >
                {style.label(series.values[at] ?? 0)}
              </text>
            ),
          );
        }
      });
    });
  } else {
    const running = chart.categories.map(() => 0);
    chart.series.forEach((series, s) => {
      const segments: [number, number, number][][] = [];
      let current: [number, number, number][] = [];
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
        current.push([bandStart(at) + bandSize / 2, valuePos(level), at]);
      });
      if (current.length > 0) segments.push(current);

      for (const points of segments) {
        const line = points.map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x} ${y}`).join(" ");
        if (chart.kind === "area") {
          const first = points[0];
          const last = points[points.length - 1];
          if (first && last) {
            push(
              <path
                d={`${line} L${last[0]} ${zero} L${first[0]} ${zero} Z`}
                fill={series.colour}
                fillOpacity={0.85}
              />,
            );
          }
        } else {
          if (points.length > 1) {
            push(
              <path
                d={line}
                fill="none"
                stroke={series.colour}
                strokeWidth={3}
                strokeLinejoin="round"
              />,
            );
          }
          for (const [x, y] of points) {
            push(<circle cx={x} cy={y} r={3.5} fill={series.colour} />);
          }
        }
        if (chart.dataLabels) {
          for (const [x, y, at] of points) {
            push(
              <text
                x={x}
                y={y - 8}
                textAnchor="middle"
                fontSize={style.labelSize}
                fill={style.labelColour}
              >
                {style.label(series.values[at] ?? 0)}
              </text>,
            );
          }
        }
      }
    });
  }
  return <g>{parts}</g>;
}
