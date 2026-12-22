/**
 * Time-axis (`c:dateAx`) layout helpers for `axisChart` (#4908): maps Excel serial dates onto
 * the axis in its base unit (proportional days, or whole months and years), orders points
 * chronologically, bounds bar width by the shortest gap between distinct dates, and picks evenly
 * stepped date labels respecting 1900/1904 epochs.
 */
import { displayNumber } from "../../../../core/documents/formats/numberDisplay";
import { isDateFormat } from "../../../../core/documents/formats/numbers";
import type { ChartDateAxis, ChartTimeUnit } from "../../../../core/documents/formats/officeChart";
import { chartTextWidth } from "./chartLabels";

const MS_PER_DAY = 86_400_000;
/** Dates at least this far apart are one to a month, so their labels step by months. */
const SHORTEST_MONTH = 28;
const MONTH_STEPS = [1, 2, 3, 6, 12, 24, 36, 60, 120, 240, 600, 1200];
/** How far past the axis' last day a date still counts as on it. */
const DAY_SLACK = 1e-6;
const MULTIPLES = [1, 2, 3, 4, 5, 6, 10, 12, 20, 50, 100, 200, 500, 1000];

function epochMs(date1904: boolean): number {
  return date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
}

function serialToUtc(serial: number, date1904: boolean): Date {
  return new Date(epochMs(date1904) + Math.round(serial * MS_PER_DAY));
}

function utcToSerial(year: number, month: number, day: number, date1904: boolean): number {
  return (Date.UTC(year, month, day) - epochMs(date1904)) / MS_PER_DAY;
}

function monthOf(serial: number, date1904: boolean): number {
  const date = serialToUtc(serial, date1904);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

/** The same day `amount` months on; a month's last day lands on the last day of the other month. */
function addMonths(serial: number, amount: number, date1904: boolean): number {
  const date = serialToUtc(serial, date1904);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const lastDay = (at: number) => new Date(Date.UTC(year, at + 1, 0)).getUTCDate();
  const day = date.getUTCDate();
  const target = lastDay(month + amount);
  return utcToSerial(
    year,
    month + amount,
    day === lastDay(month) ? target : Math.min(day, target),
    date1904,
  );
}

interface TickRange {
  min: number;
  max: number;
  date1904: boolean;
  place(serial: number): number;
}

/** Where a date stands on an axis of `unit`: its day, its month or its year, one apart each. */
function unitOf(serial: number, unit: ChartTimeUnit, date1904: boolean): number {
  if (unit === "days") return serial;
  const month = monthOf(serial, date1904);
  return unit === "months" ? month : Math.floor(month / 12);
}

function shortestGap(sorted: readonly number[]): number {
  let least = Number.POSITIVE_INFINITY;
  sorted.forEach((value, at) => {
    const gap = value - (sorted[at - 1] ?? value);
    if (gap > 0) least = Math.min(least, gap);
  });
  return least;
}

function commonStep(values: readonly number[]): number {
  let step = 0;
  for (const value of values) {
    let a = Math.abs(value - (values[0] ?? 0));
    while (a > 0) [step, a] = [a, step % a];
  }
  return step;
}

function firstOfMonthTicks(
  minSerial: number,
  maxSerial: number,
  step: number,
  date1904: boolean,
): number[] {
  const firstDay = (month: number) => utcToSerial(Math.floor(month / 12), month % 12, 1, date1904);
  let month = monthOf(minSerial, date1904);
  if (step % 12 === 0) month -= month % 12;
  if (firstDay(month) < minSerial - 1e-6) month += step;
  const out: number[] = [];
  for (; firstDay(month) <= maxSerial + 1e-6; month += step) out.push(firstDay(month));
  return out;
}

function dayTicks(from: number, maxSerial: number, step: number): number[] {
  const out: number[] = [];
  for (let t = from; t <= maxSerial + DAY_SLACK; t += step) out.push(t);
  return out;
}

/** Every `step` months from `anchor`, across the axis on both sides of it, on a month's own date if it has one. */
function monthTicks(
  anchor: number,
  step: number,
  range: TickRange,
  ownDates: ReadonlyMap<number, number>,
): number[] {
  const { min, max, place, date1904 } = range;
  const at = (count: number) => {
    const serial = addMonths(anchor, count * step, date1904);
    return ownDates.get(monthOf(serial, date1904)) ?? serial;
  };
  let count = Math.floor((monthOf(min, date1904) - monthOf(anchor, date1904)) / step);
  if (place(at(count)) < place(min)) count++;
  const out: number[] = [];
  for (; place(at(count)) <= place(max); count++) out.push(at(count));
  return out;
}

/** Evenly spaced dates across days that share months: every few days, or the first of a month or year. */
function denseTicks(minSerial: number, maxSerial: number, date1904: boolean): number[] {
  const span = maxSerial - minSerial;
  if (span <= 50) {
    for (const step of span <= 14 ? [1, 2, 3] : [5, 7, 10]) {
      const ticks = dayTicks(Math.ceil(minSerial - 1e-9), maxSerial, step);
      if (ticks.length <= 7) return ticks;
    }
  }
  for (const step of span <= 730 ? [1, 2, 3, 6] : [12, 24, 60, 120, 240]) {
    const ticks = firstOfMonthTicks(minSerial, maxSerial, step, date1904);
    if (ticks.length >= 2 && ticks.length <= 7) return ticks;
  }
  return span <= 730
    ? dayTicks(minSerial, maxSerial, Math.max(14, Math.ceil(span / 5)))
    : [minSerial, maxSerial];
}

/** The dates an axis could name, closest step first: the file's own step and its multiples, else ours. */
function* tickChoices(input: {
  dateAxis: ChartDateAxis;
  dates: readonly number[];
  range: TickRange;
  most: number;
}): Generator<number[]> {
  const { dateAxis, dates, range, most } = input;
  const { min, max, date1904 } = range;
  const base = dateAxis.baseUnit ?? "days";
  const onePerMonth = base !== "days" || shortestGap(dates) >= SHORTEST_MONTH;
  const anchor = onePerMonth ? (dates[0] ?? min) : min;
  const months = monthOf(max, date1904) - monthOf(min, date1904);
  const ownDates = new Map(
    onePerMonth ? dates.map((date) => [monthOf(date, date1904), date] as const) : [],
  );
  const spacing = base === "days" && dates.every(Number.isInteger) ? commonStep(dates) : 0;

  const majorTimeUnit = dateAxis.majorTimeUnit ?? base;
  if (dateAxis.majorUnit !== undefined && (majorTimeUnit !== "days" || base === "days")) {
    let named = false;
    for (const multiple of MULTIPLES) {
      const step = dateAxis.majorUnit * multiple;
      const inMonths = Math.round(majorTimeUnit === "years" ? step * 12 : step);
      const inDays = majorTimeUnit === "days";
      const steps = inDays ? (max - min + DAY_SLACK) / step : months / inMonths;
      if (!(steps <= most)) continue;
      const ticks = inDays
        ? dayTicks(min, max, step)
        : monthTicks(anchor, inMonths, range, ownDates);
      if (ticks.length === 0) continue;
      named = true;
      yield ticks;
    }
    // A file's step too small or too large to name a date by leaves the choice to us.
    if (named) return;
  }
  if (spacing > 1 && (!onePerMonth || spacing === SHORTEST_MONTH)) {
    // Steps of the points' own spacing, such as a week, keep each label under a point.
    const first = dates[0] ?? min;
    for (const multiple of MULTIPLES) {
      const step = spacing * multiple;
      const from = first + Math.max(0, Math.ceil((min - first) / step)) * step;
      if ((max - min) / step <= most) yield dayTicks(from, max, step);
    }
  } else if (onePerMonth) {
    const own =
      base === "years"
        ? 12 * (commonStep(dates.map(range.place)) || 1)
        : commonStep(dates.map((date) => monthOf(date, date1904))) || 1;
    for (const step of [own, ...MONTH_STEPS.filter((each) => each > own && each % own === 0)]) {
      if (months / step <= most) yield monthTicks(anchor, step, range, ownDates);
    }
  } else if (max - min < 1) {
    yield dates.filter((date) => date >= min && date <= max);
  } else {
    yield denseTicks(min, max, date1904);
  }
}

export interface DateAxisLayout {
  /** Pixels between the two closest dates. */
  stepPx: number;
  /** Category indices sorted in ascending date order. */
  orderedIndices: number[];
  /** Screen position (x for vertical charts, y for horizontal bar charts) for a serial date. */
  posForDate(serial: number): number;
  /** Formatted, collision-thinned evenly spaced ticks to draw on the axis. */
  ticks: { serial: number; pos: number; label: string }[];
  /** Width (or height for horizontal bars) of one bar, bounded by the shortest gap between dates. */
  barWidthFor(columnCount: number, stacked: boolean): number;
}

/** Plans positions, chronological point order, bar width and even-step ticks for a `<c:dateAx>`. */
export function planDateAxis(input: {
  dateAxis: ChartDateAxis;
  extraSeriesDates?: readonly ((number | null)[] | undefined)[];
  hasBars: boolean;
  horizontal: boolean;
  plotStart: number;
  plotEnd: number;
  date1904: boolean;
  reversed: boolean;
  fontSize: number;
}): DateAxisLayout | null {
  const { dateAxis, hasBars, horizontal, plotStart, plotEnd, date1904, reversed, fontSize } = input;
  const base = dateAxis.baseUnit ?? "days";
  const place = (serial: number) => unitOf(serial, base, date1904);
  const dates = [
    ...new Set(
      [dateAxis.dates, ...(input.extraSeriesDates ?? [])].flatMap((list) =>
        (list ?? []).filter((date) => date !== null),
      ),
    ),
  ].sort((a, b) => a - b);
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (first === undefined || last === undefined) return null;

  const gap = shortestGap(dates.map(place));
  const minStep = Number.isFinite(gap) ? gap : 1;

  const minSerial = dateAxis.min ?? first;
  const maxSerial =
    dateAxis.max !== undefined && dateAxis.max > minSerial
      ? dateAxis.max
      : Math.max(last, minSerial);
  const rawMin = place(minSerial);
  const rawMax = place(maxSerial);
  const pad = hasBars || rawMax === rawMin ? minStep / 2 : 0;
  const domainMin = rawMin - pad;
  const domainMax = rawMax + pad;

  const inset = hasBars ? 0 : Math.min(4, Math.max(0, (plotEnd - plotStart) / 20));
  const innerStart = plotStart + inset;
  const innerEnd = plotEnd - inset;
  const plotSpan = Math.max(1, innerEnd - innerStart);
  const posForDate = (serial: number): number => {
    const frac = (place(serial) - domainMin) / (domainMax - domainMin);
    const adjusted = reversed ? 1 - frac : frac;
    return horizontal ? innerEnd - adjusted * plotSpan : innerStart + adjusted * plotSpan;
  };

  const orderedIndices = dateAxis.dates
    .flatMap((date, index) => (date === null ? [] : [{ date, index }]))
    .sort((a, b) => a.date - b.date || a.index - b.index)
    .map((entry) => entry.index);

  const dateFormat =
    dateAxis.format && isDateFormat(dateAxis.format) ? dateAxis.format : "yyyy-mm-dd";
  // An axis of months or years names the date its point has, not another day of that month.
  const dateAt = new Map(
    base === "days" ? [] : dates.map((date) => [place(date), date] as const).reverse(),
  );
  const tickAt = (serial: number, format = dateFormat) => ({
    serial,
    pos: posForDate(serial),
    label: displayNumber(dateAt.get(place(serial)) ?? serial, format, {
      date1904,
      generalWidth: 11,
    }).text,
  });
  type Tick = ReturnType<typeof tickAt>;
  // A format coarser than the step, such as `yyyy-mm` over days, names each change once, or whole
  // dates where every label would read the same (#4925).
  const ticksAt = (serials: readonly number[]): Tick[] => {
    const named = serials.map((serial) => tickAt(serial));
    if (named.length > 1 && named.every((tick) => tick.label === named[0]?.label)) {
      return serials.map((serial) => tickAt(serial, "yyyy-mm-dd"));
    }
    return named.filter((tick, at) => tick.label !== named[at - 1]?.label);
  };
  const fits = (tick: Tick, before: Tick | undefined) =>
    !before ||
    Math.abs(tick.pos - before.pos) >=
      (horizontal
        ? fontSize * 1.35
        : (chartTextWidth(before.label, fontSize) + chartTextWidth(tick.label, fontSize)) / 2 + 8);

  let ticks: Tick[] = ticksAt([minSerial, maxSerial]);
  for (const serials of tickChoices({
    dateAxis,
    dates,
    range: { min: minSerial, max: maxSerial, date1904, place },
    most: plotSpan / Math.max(1, fontSize),
  })) {
    if (serials.length === 0) continue;
    ticks = ticksAt(serials);
    if (ticks.every((tick, at) => fits(tick, ticks[at - 1]))) break;
  }
  const shown: Tick[] = [];
  for (const tick of ticks) if (fits(tick, shown[shown.length - 1])) shown.push(tick);

  const stepPx = dates.length >= 2 ? (minStep / (domainMax - domainMin)) * plotSpan : plotSpan / 3;
  const barWidthFor = (columnCount: number, stacked: boolean): number => {
    const count = Math.max(1, columnCount);
    // Narrower than a day's room, unless a few far-apart days would then be too thin to see.
    const visible = Math.min(1, plotSpan / dates.length);
    if (stacked) return Math.min(plotSpan / 6, Math.max(visible, stepPx) * 0.7);
    return Math.min(plotSpan / 4, Math.max(visible, stepPx) * 0.8) / count;
  };

  return { stepPx, orderedIndices, posForDate, ticks: shown, barWidthFor };
}
