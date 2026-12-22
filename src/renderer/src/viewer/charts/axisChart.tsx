import { cloneElement, type ReactElement, type ReactNode } from "react";
import type { ChartData, ChartSeries } from "../../../../core/documents/formats/officeChart";
import { makeValueGeometry, rangeForAxis } from "./axisGeometry";
import {
  type AxisSeriesEntry,
  buildPercentTotals,
  effectiveSeriesGrouping,
  effectiveSeriesKind,
  type PlotBox,
  plotAxisSeries,
} from "./axisSeries";
import {
  chartTextWidth,
  fitLabel,
  measureHorizontalCategoryWidth,
  planCategoryLabels,
  planDedupedCategoryIndices,
} from "./chartLabels";
import { type AxisTicks, axisScaleFor, formatPercentFraction } from "./chartScale";
import { planDateAxis } from "./dateAxis";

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
  tickWith?(value: number, format: string | null): string;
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
  const count = chart.categories.length;
  if (count === 0) return null;

  const entries: AxisSeriesEntry[] = chart.series.map((series, seriesIndex) => ({
    series,
    seriesIndex,
    kind: effectiveSeriesKind(chart, series),
    grouping: effectiveSeriesGrouping(chart, series),
    axis: series.axis === "secondary" && chart.secondaryAxis ? "secondary" : "primary",
    dataLabels: series.dataLabels ?? chart.dataLabels,
  }));
  const percentTotals = buildPercentTotals(entries, count);

  const primaryEntries = entries.filter((e) => e.axis === "primary");
  const secondaryEntries = entries.filter((e) => e.axis === "secondary");
  const primaryPercent =
    primaryEntries.length > 0 && primaryEntries.every((e) => e.grouping === "percentStacked");
  const primaryRange = rangeForAxis(
    primaryEntries.length > 0 ? primaryEntries : entries,
    count,
    chart.valueAxis,
    chart.dispBlanksAs,
    percentTotals,
  );
  const totalWidth = area.right - area.left;
  const maxHorizontalCategoryWidth = Math.max(48, totalWidth - Math.min(96, totalWidth * 0.35) - 4);
  const categoryLabelWidth = horizontal
    ? measureHorizontalCategoryWidth(
        chart.categories,
        Math.max(10, area.bottom - style.size * 1.6 - (area.top + 4)),
        maxHorizontalCategoryWidth,
        style.size,
        chart.categoryLabelSkip,
      )
    : 0;
  const tickWith = (value: number, format: string | null) =>
    style.tickWith ? style.tickWith(value, format) : style.tick(value);
  const tickRoom = (size: number) =>
    horizontal
      ? (totalWidth - categoryLabelWidth) /
        (chartTextWidth(tickWith(primaryRange.highest, chart.axisFormat), size) + size)
      : (area.bottom - area.top) / (size * 1.4);
  const primaryScale = axisScaleFor(
    primaryRange.lowest,
    primaryRange.highest,
    chart.valueAxis,
    chart.axisFormat,
    primaryPercent,
    tickRoom(style.size),
  );
  const tickLabels = (scale: AxisTicks, percent: boolean, format: string | null) =>
    scale.ticks.map((value) =>
      percent && !format ? formatPercentFraction(value) : tickWith(value, format),
    );
  const primaryTickLabels = tickLabels(primaryScale, primaryPercent, chart.axisFormat);

  let secondaryScale: AxisTicks | null = null;
  let secondaryTickLabels: string[] = [];
  let secondaryLabelWidth = 0;
  const secCfg = chart.secondaryAxis;
  const secSize = secCfg?.textSize ?? style.size;
  const secColour = secCfg?.textColour ?? style.colour;
  if (!horizontal && secCfg && secondaryEntries.length > 0) {
    const secPercent = secCfg.percentStacked === true;
    const secRange = rangeForAxis(
      secondaryEntries,
      count,
      secCfg.scale,
      chart.dispBlanksAs,
      percentTotals,
    );
    secondaryScale = axisScaleFor(
      secRange.lowest,
      secRange.highest,
      secCfg.scale,
      secCfg.axisFormat,
      secPercent,
      tickRoom(secSize),
    );
    secondaryTickLabels = tickLabels(secondaryScale, secPercent, secCfg.axisFormat);
    secondaryLabelWidth =
      Math.max(...secondaryTickLabels.map((label) => chartTextWidth(label, secSize))) + 10;
  }

  const valueLabelWidth =
    Math.max(...primaryTickLabels.map((label) => chartTextWidth(label, style.size))) + 8;
  const plot: PlotBox = {
    left: area.left + (horizontal ? categoryLabelWidth : valueLabelWidth),
    right: area.right - (secondaryScale ? secondaryLabelWidth : 4),
    top: area.top + 4,
    bottom: area.bottom - style.size * 1.6,
  };
  if (plot.right - plot.left < 10 || plot.bottom - plot.top < 10) return null;

  const primaryAxis = makeValueGeometry(primaryScale, chart.valueAxis, plot, horizontal);
  const secondaryAxis =
    secondaryScale && secCfg ? makeValueGeometry(secondaryScale, secCfg.scale, plot, false) : null;

  const catReversed = chart.categoryReversed === true;
  const hasBars = entries.some((e) => e.kind === "column" || e.kind === "bar");
  const dateLayout = chart.dateAxis
    ? planDateAxis({
        dateAxis: chart.dateAxis,
        extraSeriesDates: chart.series.map((s) => s.dates),
        hasBars,
        horizontal,
        plotStart: horizontal ? plot.top : plot.left,
        plotEnd: horizontal ? plot.bottom : plot.right,
        date1904: chart.date1904 === true,
        reversed: catReversed,
        fontSize: style.size,
      })
    : null;

  const bandSize = (horizontal ? plot.bottom - plot.top : plot.right - plot.left) / count;
  const bandStart = (at: number) => {
    const idx = catReversed ? count - 1 - at : at;
    return horizontal ? plot.bottom - (idx + 1) * bandSize : plot.left + idx * bandSize;
  };

  const parts: ReactElement[] = [];
  const push = (node: ReactElement) => parts.push(cloneElement(node, { key: parts.length }));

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

  // Primary value axis ticks & gridlines
  primaryScale.ticks.forEach((value, at) => {
    const position = primaryAxis.valuePos(value);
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
          data-axis="primary"
        >
          {primaryTickLabels[at]}
        </text>
      ) : (
        <text
          x={plot.left - 6}
          y={position + style.size / 3}
          textAnchor="end"
          fontSize={style.size}
          fill={style.colour}
          data-axis="primary"
        >
          {primaryTickLabels[at]}
        </text>
      ),
    );
  });

  // Secondary value axis (right)
  if (secondaryAxis && secondaryScale) {
    push(
      <line
        x1={plot.right}
        x2={plot.right}
        y1={plot.top}
        y2={plot.bottom}
        stroke={secCfg?.axisColour ?? style.axis}
        strokeWidth={1}
        data-axis="secondary"
      />,
    );
    secondaryScale.ticks.forEach((value, at) => {
      const position = secondaryAxis.valuePos(value);
      if (!chart.gridlines && secCfg?.gridlines) {
        push(
          <line
            x1={plot.left}
            x2={plot.right}
            y1={position}
            y2={position}
            stroke={style.grid}
            strokeWidth={1}
          />,
        );
      }
      push(
        <text
          x={plot.right + 6}
          y={position + secSize / 3}
          textAnchor="start"
          fontSize={secSize}
          fill={secColour}
          data-axis="secondary"
        >
          {secondaryTickLabels[at]}
        </text>,
      );
    });
  }

  // Category or date axis labels
  if (dateLayout) {
    for (const tick of dateLayout.ticks) {
      const halfWidth = chartTextWidth(tick.label, style.size) / 2;
      push(
        horizontal ? (
          <text
            x={plot.left - 6}
            y={tick.pos + style.size / 3}
            textAnchor="end"
            fontSize={style.size}
            fill={style.colour}
            data-date-tick={tick.serial}
          >
            {tick.label}
          </text>
        ) : (
          <text
            x={Math.max(area.left + halfWidth, Math.min(tick.pos, area.right - halfWidth))}
            y={plot.bottom + style.size * 1.3}
            textAnchor="middle"
            fontSize={style.size}
            fill={style.colour}
            data-date-tick={tick.serial}
          >
            {tick.label}
          </text>
        ),
      );
    }
  } else {
    const rightBound = secondaryScale ? plot.right : area.right;
    const drawCatLabel = (at: number, budget: number) => {
      const label = chart.categories[at] ?? "";
      if (!label) return;
      const shown = fitLabel(label, budget, style.size);
      if (!shown) return;
      const middle = bandStart(at) + bandSize / 2;
      const halfWidth = horizontal ? 0 : chartTextWidth(shown, style.size) / 2;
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
            x={Math.max(area.left + halfWidth, Math.min(middle, rightBound - halfWidth))}
            y={plot.bottom + style.size * 1.3}
            textAnchor="middle"
            fontSize={style.size}
            fill={style.colour}
          >
            {shown}
          </text>
        ),
      );
    };
    if (chart.dedupeCategoryLabels) {
      const hBudget = horizontal ? Math.max(style.size * 2, categoryLabelWidth - 6) : Infinity;
      for (const at of planDedupedCategoryIndices(
        chart.categories,
        horizontal,
        bandSize,
        style.size,
      )) {
        drawCatLabel(at, hBudget);
      }
    } else {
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
          : {
              plotLeft: plot.left,
              areaLeft: area.left,
              areaRight: rightBound,
              reversed: catReversed,
            },
      );
      for (let at = 0; at < count; at += labelPlan.step) {
        drawCatLabel(at, labelPlan.maxWidthFor ? labelPlan.maxWidthFor(at) : labelPlan.maxWidth);
      }
    }
  }

  // Baseline axis line
  push(
    horizontal ? (
      <line
        x1={primaryAxis.zero}
        x2={primaryAxis.zero}
        y1={plot.top}
        y2={plot.bottom}
        stroke={style.axis}
        strokeWidth={1}
      />
    ) : (
      <line
        x1={plot.left}
        x2={plot.right}
        y1={primaryAxis.zero}
        y2={primaryAxis.zero}
        stroke={style.axis}
        strokeWidth={1}
      />
    ),
  );

  const { plotted, markers, dataLabels } = plotAxisSeries({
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
  });

  push(<g clipPath={`url(#${clipId})`}>{plotted}</g>);
  if (markers.length > 0) push(<g>{markers}</g>);
  if (dataLabels.length > 0) push(<g>{dataLabels}</g>);
  return <g>{parts}</g>;
}
