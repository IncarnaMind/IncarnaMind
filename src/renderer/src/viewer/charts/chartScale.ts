import { isDateFormat, splitSections } from "../../../../core/documents/formats/numbers";
import type { ChartAxisScale } from "../../../../core/documents/formats/officeChart";

/**
 * Smallest step that can be written accurately in `format` (e.g. `1` for `0`, `0.01` for `0%`,
 * `0.1` for `0.0`, `1000` for `#,##0,`). Returns `0` for General, dates, scientific or fractions.
 */
export function minExactStepForFormat(
  format: string | null | undefined,
  percentStacked = false,
): number {
  const raw = format?.trim();
  if (!raw || /^(general|@)$/i.test(raw)) return 0;
  if (isDateFormat(raw)) return 0;
  const first = (splitSections(raw)[0] ?? raw)
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "");
  if (/[eE][+-]|[/]/.test(first)) return 0;
  const digitMatch = first.match(/[0#?.,]+/);
  if (!digitMatch) return 0;
  const pattern = digitMatch[0];
  const dot = pattern.indexOf(".");
  const intPart = dot < 0 ? pattern : pattern.slice(0, dot);
  const decPart = dot < 0 ? "" : pattern.slice(dot + 1);
  const places = (decPart.match(/[0#?]/g) ?? []).length;
  let scale = 0;
  for (let i = intPart.length - 1; i >= 0 && intPart[i] === ","; i--) scale++;
  const afterDigits = first.slice((digitMatch.index ?? 0) + pattern.length);
  for (let i = 0; i < afterDigits.length && afterDigits[i] === ","; i++) scale++;
  const percents = (first.match(/%/g) ?? []).length;
  if (percentStacked && percents === 0) return 0;
  return 10 ** (3 * scale - 2 * percents - places);
}

/** "Nice" steps for a chart's value axis: 1, 2 or 5 times a power of ten (no 2.5 halves). */
export function niceScale(
  min: number,
  max: number,
  steps = 5,
  minStep = 0,
): { min: number; max: number; step: number } {
  if (max === min) {
    if (max === 0) return { min: 0, max: Math.max(1, minStep), step: Math.max(0.2, minStep) };
    return max > 0 ? niceScale(0, max, steps, minStep) : niceScale(min, 0, steps, minStep);
  }
  const raw = Math.max((max - min) / steps, minStep);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((each) => each * magnitude >= raw - 1e-12) ?? 10) * magnitude;
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step };
}

const MOST_TICKS = 24;

/** The least of 1, 2, 5, 10, 20… that is no less than `least`. */
function niceMultiple(least: number): number {
  if (least <= 1 + 1e-9) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(least));
  return ([1, 2, 5].find((each) => each * magnitude >= least - 1e-9) ?? 10) * magnitude;
}

/** The file's own step, unless it is so small or so large beside the values that no axis is read by it. */
function usableStep(
  explicit: ChartAxisScale | undefined,
  lowest: number,
  highest: number,
): number | undefined {
  const step = explicit?.majorUnit;
  if (step === undefined) return undefined;
  const steps = ((explicit?.max ?? highest) - (explicit?.min ?? lowest) || 1) / step;
  return steps >= 1e-3 && steps <= 1e3 * MOST_TICKS ? step : undefined;
}

export interface AxisTicks {
  min: number;
  max: number;
  ticks: number[];
  logBase?: number;
}

/**
 * Value-axis bounds and ticks, honouring explicit min/max, step, log scale and axis format precision.
 * A step of the file's own that would write more than `room` ticks takes a multiple of itself.
 */
export function axisScaleFor(
  lowest: number,
  highest: number,
  explicit?: ChartAxisScale,
  axisFormat?: string | null,
  percentStacked = false,
  room = MOST_TICKS,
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

  const minStep = minExactStepForFormat(axisFormat, percentStacked);
  const own = usableStep(explicit, lowest, highest);
  const auto = own
    ? {
        min: Math.floor(lowest / own + 1e-9) * own,
        max: Math.max(Math.ceil(highest / own - 1e-9), Math.floor(lowest / own + 1e-9) + 1) * own,
        step: own,
      }
    : niceScale(lowest, highest, 5, minStep);
  const min = explicit?.min ?? auto.min;
  const max = explicit?.max ?? auto.max;
  const effectiveMax = max > min ? max : min + Math.max(1, minStep);
  const most = Math.max(1, Math.min(room, MOST_TICKS) - 1);
  const step = own
    ? own * niceMultiple((effectiveMax - min) / own / most)
    : explicit?.min !== undefined || explicit?.max !== undefined
      ? niceScale(min, effectiveMax, 5, minStep).step
      : auto.step;
  const lastTick = effectiveMax + (own ? step * 1e-9 : step / 2);
  const ticks: number[] = [];
  for (let i = 0; i < MOST_TICKS; i++) {
    const raw = min + i * step;
    if (raw > lastTick) break;
    const clean = Math.abs(raw) < step * 1e-9 ? 0 : Number(raw.toPrecision(12));
    ticks.push(clean);
  }
  if (ticks.length === 0) ticks.push(min, effectiveMax);
  return { min, max: effectiveMax, ticks };
}

/** Formats a 0..1 fraction as a percent tick label when a 100%-stacked chart has no axis format. */
export const formatPercentFraction = (value: number): string => {
  const pct = Math.round(value * 100 * 1e6) / 1e6;
  return `${Math.abs(pct) >= 1000 ? pct.toLocaleString("en-US") : pct}%`;
};
