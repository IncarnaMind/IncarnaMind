/**
 * Value-axis range and coordinate geometry for `axisChart` (#2079, #4908). Pure.
 */
import type { ChartAxisScale, ChartData } from "../../../../core/documents/formats/officeChart";
import {
  type AxisSeriesEntry,
  type PlotBox,
  seriesValueAt,
  type ValueAxisGeometry,
} from "./axisSeries";
import type { AxisTicks } from "./chartScale";

export function rangeForAxis(
  entries: readonly AxisSeriesEntry[],
  count: number,
  explicit: ChartAxisScale | undefined,
  blanks: ChartData["dispBlanksAs"],
  percentTotals: ReadonlyMap<string, number[]>,
): { lowest: number; highest: number } {
  const isLog = explicit?.logBase !== undefined && explicit.logBase > 1;
  let lowest = isLog ? Number.POSITIVE_INFINITY : 0;
  let highest = 0;

  const stackGroups = new Map<string, AxisSeriesEntry[]>();
  const unstacked: AxisSeriesEntry[] = [];
  for (const entry of entries) {
    if (entry.grouping === "stacked" || entry.grouping === "percentStacked") {
      const key = `${entry.kind}:${entry.axis}`;
      const list = stackGroups.get(key) ?? [];
      list.push(entry);
      stackGroups.set(key, list);
    } else {
      unstacked.push(entry);
    }
  }

  for (let at = 0; at < count; at++) {
    for (const group of stackGroups.values()) {
      let positive = 0;
      let negative = 0;
      for (const entry of group) {
        const value = seriesValueAt(entry, at, blanks, percentTotals) ?? 0;
        if (value >= 0) positive += value;
        else negative += value;
      }
      highest = Math.max(highest, positive);
      lowest = Math.min(lowest, negative);
    }
    for (const entry of unstacked) {
      const value = seriesValueAt(entry, at, blanks, percentTotals);
      if (value === null) continue;
      highest = Math.max(highest, value);
      lowest = Math.min(lowest, value);
    }
  }
  if (!Number.isFinite(lowest)) lowest = 0;
  return { lowest, highest };
}

export function makeValueGeometry(
  scale: AxisTicks,
  explicit: ChartAxisScale | undefined,
  plot: PlotBox,
  horizontal: boolean,
): ValueAxisGeometry {
  const reversed = explicit?.reversed === true;
  const fracOf = (value: number): number => {
    if (scale.logBase !== undefined) {
      const logMin = Math.log(Math.max(scale.min, 1e-12));
      const logMax = Math.log(Math.max(scale.max, scale.min * 1.001));
      const logVal = Math.log(Math.max(value, 1e-12));
      const raw = (logVal - logMin) / (logMax - logMin || 1);
      return reversed ? 1 - raw : raw;
    }
    const raw = (value - scale.min) / (scale.max - scale.min || 1);
    return reversed ? 1 - raw : raw;
  };
  const valuePos = (value: number) =>
    horizontal
      ? plot.left + fracOf(value) * (plot.right - plot.left)
      : plot.bottom - fracOf(value) * (plot.bottom - plot.top);
  const baseline =
    scale.logBase !== undefined ? scale.min : Math.max(scale.min, Math.min(scale.max, 0));
  return {
    scale,
    baseline,
    zero: valuePos(baseline),
    valuePos,
    inScaleRange: (v) => v >= scale.min - 1e-9 && v <= scale.max + 1e-9,
  };
}
