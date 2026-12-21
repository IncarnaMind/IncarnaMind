import type { ChartAxisScale } from "../../../../core/documents/formats/officeChart";

/** "Nice" steps for a chart's value axis from `min` to `max`: round numbers, as Office picks them. */
export function niceScale(
  min: number,
  max: number,
  steps = 5,
): { min: number; max: number; step: number } {
  if (max === min) {
    if (max === 0) return { min: 0, max: 1, step: 0.2 };
    return max > 0 ? niceScale(0, max, steps) : niceScale(min, 0, steps);
  }
  const raw = (max - min) / steps;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((each) => each * magnitude >= raw) ?? 10) * magnitude;
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step };
}

export interface AxisTicks {
  min: number;
  max: number;
  ticks: number[];
  logBase?: number;
}

/** Value-axis bounds and ticks, honouring explicit min/max or log scale when the file sets them (#2079). */
export function axisScaleFor(
  lowest: number,
  highest: number,
  explicit?: ChartAxisScale,
): AxisTicks {
  const base = explicit?.logBase;
  if (base !== undefined && base > 1) {
    const posLow = lowest > 0 ? lowest : 1;
    const posHigh = highest > posLow ? highest : posLow * base;
    const lo = explicit?.min !== undefined && explicit.min > 0 ? explicit.min : posLow;
    const hi = explicit?.max !== undefined && explicit.max > lo ? explicit.max : posHigh;
    const minExp = Math.floor(Math.log(lo) / Math.log(base) + 1e-9);
    const maxExp = Math.ceil(Math.log(hi) / Math.log(base) - 1e-9);
    const min = explicit?.min ?? base ** minExp;
    const max = explicit?.max ?? base ** Math.max(maxExp, minExp + 1);
    const ticks: number[] = [];
    for (let e = minExp; e <= Math.max(maxExp, minExp + 1) && ticks.length < 20; e++) {
      const value = base ** e;
      if (value >= min * (1 - 1e-9) && value <= max * (1 + 1e-9)) ticks.push(value);
    }
    if (ticks.length === 0) ticks.push(min, max);
    return { min, max, ticks, logBase: base };
  }

  const auto = niceScale(lowest, highest);
  const min = explicit?.min ?? auto.min;
  const max = explicit?.max ?? auto.max;
  const effectiveMax = max > min ? max : min + 1;
  const step =
    explicit?.min !== undefined || explicit?.max !== undefined
      ? niceScale(min, effectiveMax).step
      : auto.step;
  const ticks: number[] = [];
  for (let value = min; value <= effectiveMax + step / 2 && ticks.length < 24; value += step) {
    ticks.push(value);
  }
  if (ticks.length === 0) ticks.push(min, effectiveMax);
  return { min, max: effectiveMax, ticks };
}
