import { Fragment, type ReactNode, useId } from "react";
import { displayNumber } from "../../../../core/documents/formats/numberDisplay";
import type { ChartData, ChartSeries } from "../../../../core/documents/formats/officeChart";
import { axisChart, type ChartArea, type ChartStyle } from "./axisChart";
import { CHART_FONT, chartTextWidth } from "./chartLabels";

/** Chart text: Office's default 10 pt, in CSS pixels, and its title's 14 pt. */
const TEXT = 13.3;
const TITLE = 18.6;
const GRID = "#D9D9D9";
const AXIS = "#BFBFBF";

function labelFormatFor(chart: ChartData, series: ChartSeries, at: number): string | null {
  if (series.pointFormats !== undefined) return series.pointFormats[at] ?? null;
  if (series.labelFormat !== undefined) return series.labelFormat;
  return chart.labelFormat;
}

function chartStyle(chart: ChartData): ChartStyle {
  const size = chart.textSize ?? TEXT;
  const colour = chart.textColour ?? "#595959";
  const date1904 = chart.date1904 === true;
  const formatWith = (value: number, code: string | null) =>
    displayNumber(value, code ?? "General", { date1904, generalWidth: 11 }).text;
  return {
    size,
    colour,
    labelSize: chart.labelSize ?? size,
    labelColour: chart.labelColour ?? colour,
    grid: chart.gridColour ?? GRID,
    axis: chart.axisColour ?? AXIS,
    label: (value, series, at) => formatWith(value, labelFormatFor(chart, series, at)),
    tick: (value) => formatWith(value, chart.axisFormat),
    tickWith: (value, format) => formatWith(value, format),
  };
}

/** A label's lines around the height of a single one; a line break between them keeps its text whole. */
function centredLines(lines: readonly string[], x: number, lineHeight: number): ReactNode {
  if (lines.length === 1) return lines[0];
  return lines.map((line, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: lines never reorder
    <Fragment key={at}>
      {at > 0 && "\n"}
      <tspan x={x} dy={at === 0 ? (-(lines.length - 1) / 2) * lineHeight : lineHeight}>
        {line}
      </tspan>
    </Fragment>
  ));
}

function roundChart(chart: ChartData, area: ChartArea, style: ChartStyle) {
  const series = chart.series[0];
  if (!series) return null;
  const rawValues = series.values.map((value) => value ?? 0);
  const values = rawValues.map((value) =>
    chart.absRoundSlices ? Math.abs(value) : Math.max(0, value),
  );
  const total = values.reduce((sum, each) => sum + each, 0);
  if (total <= 0) return null;
  const cx = (area.left + area.right) / 2;
  const cy = (area.top + area.bottom) / 2;
  const radius = Math.max(4, Math.min(area.right - area.left, area.bottom - area.top) / 2 - 4);
  const hole = chart.kind === "doughnut" ? radius * 0.5 : 0;
  const showPercent = chart.dataLabelPercent === true;
  const showVal = chart.dataLabelValue ?? !showPercent;
  const separator = chart.dataLabelSeparator ?? ", ";
  const date1904 = chart.date1904 === true;
  const formatPercent = (fraction: number, at: number) => {
    const fmt = series.pointPercentFormats?.[at] ?? chart.percentLabelFormat ?? "0%";
    return displayNumber(fraction, fmt, { date1904, generalWidth: 11 }).text;
  };
  let angle = -Math.PI / 2;
  return values.map((value, at) => {
    const sweep = (value / total) * Math.PI * 2;
    const start = angle;
    angle += sweep;
    const end = angle;
    const point = (r: number, a: number) => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
    const large = sweep > Math.PI ? 1 : 0;
    const d =
      sweep >= Math.PI * 2 - 1e-6
        ? `M${point(radius, 0)} A${radius} ${radius} 0 1 1 ${point(radius, Math.PI)} A${radius} ${radius} 0 1 1 ${point(radius, 0)} Z`
        : hole > 0
          ? `M${point(radius, start)} A${radius} ${radius} 0 ${large} 1 ${point(radius, end)} L${point(hole, end)} A${hole} ${hole} 0 ${large} 0 ${point(hole, start)} Z`
          : `M${cx} ${cy} L${point(radius, start)} A${radius} ${radius} 0 ${large} 1 ${point(radius, end)} Z`;
    const mid = (start + end) / 2;
    const labelRadius = hole > 0 ? (radius + hole) / 2 : radius * 0.65;
    const sliceLines = () => {
      const parts: string[] = [];
      if (showVal) parts.push(style.label(rawValues[at] ?? 0, series, at));
      if (showPercent) parts.push(formatPercent(value / total, at));
      return parts.join(separator).split(/\r\n?|\n/);
    };
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: slices never reorder
      <g key={at}>
        <path
          d={d}
          fill={series.pointColours[at] ?? series.colour}
          stroke="#FFFFFF"
          strokeWidth={1.5}
        />
        {chart.dataLabels && value > 0 && (
          <text
            x={cx + labelRadius * Math.cos(mid)}
            y={cy + labelRadius * Math.sin(mid) + style.labelSize / 3}
            textAnchor="middle"
            fontSize={style.labelSize}
            fill={style.labelColour}
          >
            {centredLines(sliceLines(), cx + labelRadius * Math.cos(mid), style.labelSize * 1.2)}
          </text>
        )}
      </g>
    );
  });
}

/**
 * Shared Office DrawingML chart renderer for PowerPoint slides and Excel workbooks (#2079):
 * columns, bars, lines and areas on a value axis with gridlines, pies and doughnuts in their
 * slices' colours, a title and a legend. Text is SVG text.
 */
export function OfficeChartView({
  chart,
  width,
  height,
  className = "slide-chart",
  ariaLabel,
  seriesLabel,
}: {
  chart: ChartData;
  width: number;
  height: number;
  className?: string;
  ariaLabel?: string;
  /** Fallback name when a series has no title (`"Series 1"` / `"系列 1"`). */
  seriesLabel?: (index: number) => string;
}) {
  const clipId = useId();
  const style = chartStyle(chart);
  const { colour, size } = style;
  const pad = 8;
  let top = pad;
  let bottom = height - pad;
  let left = pad;
  let right = width - pad;
  const title = chart.title ? (
    <text x={width / 2} y={top + TITLE} textAnchor="middle" fontSize={TITLE} fill={colour}>
      {chart.title}
    </text>
  ) : null;
  if (title) top += TITLE * 1.6;

  const round = chart.kind === "pie" || chart.kind === "doughnut";
  const legendEntries = round
    ? chart.categories.map((name, at) => ({
        name,
        colour: chart.series[0]?.pointColours[at] ?? chart.series[0]?.colour ?? "#4472C4",
        lineSwatch: false,
      }))
    : chart.series.map((series, index) => ({
        name: series.name || seriesLabel?.(index + 1) || "",
        colour: series.colour,
        lineSwatch: chart.kind === "combo" && series.kind === "line",
      }));
  const swatchEl = (
    x: number,
    y: number,
    swatch: number,
    entry: { colour: string; lineSwatch: boolean },
  ) =>
    entry.lineSwatch ? (
      <>
        <line
          x1={x}
          x2={x + swatch}
          y1={y + swatch / 2}
          y2={y + swatch / 2}
          stroke={entry.colour}
          strokeWidth={2.5}
        />
        <circle cx={x + swatch / 2} cy={y + swatch / 2} r={2.5} fill={entry.colour} />
      </>
    ) : (
      <rect x={x} y={y} width={swatch} height={swatch} fill={entry.colour} />
    );
  let legend: ReactNode = null;
  if (chart.legend && legendEntries.length > 0) {
    const swatch = size * 0.7;
    if (chart.legend === "bottom" || chart.legend === "top") {
      const widths = legendEntries.map(
        (entry) => swatch + 6 + chartTextWidth(entry.name, size) + 16,
      );
      const total = widths.reduce((sum, each) => sum + each, 0);
      const y = chart.legend === "bottom" ? bottom - size : top + size * 0.2;
      let x = Math.max(left, width / 2 - total / 2);
      legend = legendEntries.map((entry, at) => {
        const at0 = x;
        x += widths[at] ?? 0;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries never reorder
          <g key={at}>
            {swatchEl(at0, y, swatch, entry)}
            <text x={at0 + swatch + 6} y={y + swatch} fontSize={size} fill={colour}>
              {entry.name}
            </text>
          </g>
        );
      });
      if (chart.legend === "bottom") bottom -= size * 2;
      else top += size * 1.8;
    } else {
      const widest = Math.max(...legendEntries.map((entry) => chartTextWidth(entry.name, size)));
      const blockWidth = swatch + 6 + widest;
      const x = chart.legend === "right" ? right - blockWidth : left;
      const startY = (top + bottom) / 2 - (legendEntries.length * size * 1.5) / 2;
      legend = legendEntries.map((entry, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: entries never reorder
        <g key={at}>
          {swatchEl(x, startY + at * size * 1.5, swatch, entry)}
          <text
            x={x + swatch + 6}
            y={startY + at * size * 1.5 + swatch}
            fontSize={size}
            fill={colour}
          >
            {entry.name}
          </text>
        </g>
      ));
      if (chart.legend === "right") right -= blockWidth + 12;
      else left += blockWidth + 12;
    }
  }

  const plot = round
    ? roundChart(chart, { left, top, right, bottom }, style)
    : axisChart(chart, { left, top, right, bottom }, style, clipId);
  return (
    <svg
      className={className}
      width={Math.max(width, 1)}
      height={Math.max(height, 1)}
      fontFamily={CHART_FONT}
      role="img"
      aria-label={ariaLabel ?? chart.title ?? undefined}
    >
      {title}
      {plot}
      {legend}
    </svg>
  );
}
