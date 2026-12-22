import { chooseSection, parseSection } from "../../../../core/documents/formats/numberDisplay";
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

const isWhole = (value: number) => Math.abs(value - Math.round(value)) <= Math.abs(value) * 1e-11;

/** Whether `format` writes `value` itself, not one it is rounded to. */
function writesExactly(value: number, format: string | null | undefined): boolean {
  const code = format?.trim();
  if (!code || value === 0 || isDateFormat(code)) return true;
  const [{ body }] = chooseSection(splitSections(code).map(parseSection), value);
  const shown = body.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
  const mantissa = /[0#?](?:\.([0#?]*))?E[+-]/i.exec(shown);
  if (mantissa) {
    const digits = Math.min(15, 1 + (mantissa[1]?.length ?? 0));
    return Math.abs(Number(value.toPrecision(digits)) - value) <= Math.abs(value) * 1e-9;
  }
  const denominator = /[0#?]\s*\/\s*([0#?]+|\d+)/.exec(shown)?.[1];
  if (denominator !== undefined) {
    if (/\d*[1-9]/.test(denominator)) return isWhole(value * Number(denominator));
    const most = 10 ** Math.min(3, denominator.length) - 1;
    return Array.from({ length: most }, (_, at) => at + 1).some((each) => isWhole(value * each));
  }
  const step = minExactStepForFormat(body);
  return step === 0 || isWhole(value / step);
}

/**
 * The axis by the file's own step. Where its ticks need more than `room`, or its format can't
 * write them, it takes the first multiple of the step that fits and is written exactly. Null when
 * there is none, or the step is far too small or too large for the values to be read by it.
 */
function ticksByOwnStep(
  lowest: number,
  highest: number,
  explicit: ChartAxisScale | undefined,
  axisFormat: string | null | undefined,
  room: number,
): AxisTicks | null {
  const own = explicit?.majorUnit;
  if (own === undefined) return null;
  const steps = ((explicit?.max ?? highest) - (explicit?.min ?? lowest) || 1) / own;
  if (steps < 0.1 || steps > 1e3 * MOST_TICKS) return null;
  const first = Math.floor(lowest / own + 1e-9);
  const min = explicit?.min ?? first * own;
  const max = explicit?.max ?? Math.max(Math.ceil(highest / own - 1e-9), first + 1) * own;
  const span = max - min;
  const least = span / own / Math.max(1, Math.min(room, MOST_TICKS) - 1);
  for (let ten = 10 ** Math.max(0, Math.floor(Math.log10(least))); own * ten <= span; ten *= 10) {
    for (const each of [1, 2, 5, 4]) {
      const step = own * ten * each;
      if (ten * each < least - 1e-9 || step > span * (1 + 1e-9)) continue;
      const ticks = Array.from({ length: Math.floor(span / step + 1e-9) + 1 }, (_, at) =>
        cleanTick(min + at * step, step),
      );
      if (ticks.every((tick) => writesExactly(tick, axisFormat))) return { min, max, ticks };
    }
  }
  return null;
}

/** A tick without the noise of floating-point steps. */
const cleanTick = (raw: number, step: number): number =>
  Math.abs(raw) < step * 1e-9 ? 0 : Number(raw.toPrecision(12));

export interface AxisTicks {
  min: number;
  max: number;
  ticks: number[];
  logBase?: number;
}

/**
 * Value-axis bounds and ticks, honouring explicit min/max, step, log scale and axis format precision.
 * `room` is how many tick labels fit without touching.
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

  const byOwnStep = ticksByOwnStep(lowest, highest, explicit, axisFormat, room);
  if (byOwnStep) return byOwnStep;

  const minStep = minExactStepForFormat(axisFormat, percentStacked);
  const auto = niceScale(lowest, highest, 5, minStep);
  const min = explicit?.min ?? auto.min;
  const max = explicit?.max ?? auto.max;
  const effectiveMax = max > min ? max : min + Math.max(1, minStep);
  const step =
    explicit?.min !== undefined || explicit?.max !== undefined
      ? niceScale(min, effectiveMax, 5, minStep).step
      : auto.step;
  const ticks: number[] = [];
  for (let i = 0; i < MOST_TICKS; i++) {
    const raw = min + i * step;
    if (raw > effectiveMax + step / 2) break;
    ticks.push(cleanTick(raw, step));
  }
  if (ticks.length === 0) ticks.push(min, effectiveMax);
  return { min, max: effectiveMax, ticks };
}

/** Formats a 0..1 fraction as a percent tick label when a 100%-stacked chart has no axis format. */
export const formatPercentFraction = (value: number): string => {
  const pct = Math.round(value * 100 * 1e6) / 1e6;
  return `${Math.abs(pct) >= 1000 ? pct.toLocaleString("en-US") : pct}%`;
};
