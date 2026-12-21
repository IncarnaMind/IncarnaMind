/**
 * Time-axis (`c:dateAx`) layout helpers for `axisChart` (#4908): maps Excel serial dates onto
 * proportional positions, orders points chronologically, bounds bar width by the shortest gap
 * between distinct dates, and generates evenly spaced date tick labels respecting 1900/1904 epochs.
 */
import { displayNumber } from "../../../../core/documents/formats/numberDisplay";
import { isDateFormat } from "../../../../core/documents/formats/numbers";
import type { ChartDateAxis, ChartTimeUnit } from "../../../../core/documents/formats/officeChart";
import { chartTextWidth } from "./chartLabels";

const MS_PER_DAY = 86_400_000;

function epochMs(date1904: boolean): number {
  return date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
}

function serialToUtc(serial: number, date1904: boolean): Date {
  return new Date(epochMs(date1904) + Math.round(serial * MS_PER_DAY));
}

function utcToSerial(year: number, month: number, day: number, date1904: boolean): number {
  return (Date.UTC(year, month, day) - epochMs(date1904)) / MS_PER_DAY;
}

function addTimeUnit(
  serial: number,
  amount: number,
  unit: ChartTimeUnit,
  date1904: boolean,
): number {
  if (unit === "days") return serial + amount;
  const d = serialToUtc(serial, date1904);
  if (unit === "months") {
    return utcToSerial(d.getUTCFullYear(), d.getUTCMonth() + amount, d.getUTCDate(), date1904);
  }
  return utcToSerial(d.getUTCFullYear() + amount, d.getUTCMonth(), d.getUTCDate(), date1904);
}

function calendarTicks(
  minSerial: number,
  maxSerial: number,
  unit: "months" | "years",
  step: number,
  date1904: boolean,
): number[] {
  const start = serialToUtc(minSerial, date1904);
  let y = start.getUTCFullYear();
  let m = unit === "years" ? 0 : start.getUTCMonth();
  let current = utcToSerial(y, m, 1, date1904);
  if (current < minSerial - 1e-6) {
    if (unit === "years") y += step;
    else m += step;
    current = utcToSerial(y, m, 1, date1904);
  }
  const out: number[] = [];
  while (current <= maxSerial + 1e-6 && out.length < 48) {
    out.push(current);
    if (unit === "years") y += step;
    else m += step;
    current = utcToSerial(y, m, 1, date1904);
  }
  return out;
}

function dayTicks(minSerial: number, maxSerial: number, stepDays: number): number[] {
  const out: number[] = [];
  const start = Math.ceil(minSerial - 1e-9);
  for (let t = start; t <= maxSerial + 1e-6 && out.length < 48; t += stepDays) {
    out.push(t);
  }
  return out;
}

/** Picks evenly spaced serial date ticks across `[minSerial, maxSerial]`. */
export function buildDateTicks(
  minSerial: number,
  maxSerial: number,
  date1904: boolean,
  majorUnit?: number,
  majorTimeUnit?: ChartTimeUnit,
): number[] {
  const span = Math.max(0, maxSerial - minSerial);
  if (span === 0) return [minSerial];

  if (majorUnit !== undefined && majorUnit > 0) {
    const unit: ChartTimeUnit = majorTimeUnit ?? "days";
    const out: number[] = [];
    let current = minSerial;
    while (current <= maxSerial + 1e-6 && out.length < 48) {
      out.push(current);
      const next = addTimeUnit(current, majorUnit, unit, date1904);
      if (next <= current) break;
      current = next;
    }
    return out.length > 0 ? out : [minSerial, maxSerial];
  }

  if (span <= 14) {
    for (const step of [1, 2, 3, 5]) {
      const ticks = dayTicks(minSerial, maxSerial, step);
      if (ticks.length <= 7) return ticks;
    }
    return dayTicks(minSerial, maxSerial, 7);
  }
  if (span <= 50) {
    for (const step of [5, 7, 10, 14]) {
      const ticks = dayTicks(minSerial, maxSerial, step);
      if (ticks.length <= 7) return ticks;
    }
    return dayTicks(minSerial, maxSerial, 14);
  }
  if (span <= 730) {
    for (const step of [1, 2, 3, 6]) {
      const ticks = calendarTicks(minSerial, maxSerial, "months", step, date1904);
      if (ticks.length >= 2 && ticks.length <= 7) return ticks;
    }
    return dayTicks(minSerial, maxSerial, Math.max(14, Math.ceil(span / 5)));
  }
  for (const step of [1, 2, 5, 10, 20]) {
    const ticks = calendarTicks(minSerial, maxSerial, "years", step, date1904);
    if (ticks.length >= 2 && ticks.length <= 7) return ticks;
  }
  return [minSerial, maxSerial];
}

export interface DateAxisLayout {
  domainMin: number;
  domainMax: number;
  minStep: number;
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
  const allDates: number[] = [];
  for (const d of dateAxis.dates) {
    if (d !== null && Number.isFinite(d)) allDates.push(d);
  }
  for (const list of input.extraSeriesDates ?? []) {
    for (const d of list ?? []) {
      if (d !== null && Number.isFinite(d)) allDates.push(d);
    }
  }
  if (allDates.length === 0) return null;

  const unique = [...new Set(allDates)].sort((a, b) => a - b);
  const dataMin = unique[0] as number;
  const dataMax = unique[unique.length - 1] as number;
  let minStep = Number.POSITIVE_INFINITY;
  for (let i = 1; i < unique.length; i++) {
    const gap = (unique[i] as number) - (unique[i - 1] as number);
    if (gap > 0 && gap < minStep) minStep = gap;
  }
  if (!Number.isFinite(minStep)) minStep = 1;

  const rawMin = dateAxis.min ?? dataMin;
  const rawMax =
    dateAxis.max !== undefined && dateAxis.max > rawMin ? dateAxis.max : Math.max(dataMax, rawMin);
  const pad = hasBars || rawMax === rawMin ? minStep / 2 : 0;
  const domainMin = dateAxis.min !== undefined ? dateAxis.min : rawMin - pad;
  const domainMax =
    dateAxis.max !== undefined && dateAxis.max > domainMin
      ? dateAxis.max
      : rawMax + (pad > 0 ? pad : rawMax === domainMin ? 1 : 0);

  const inset = hasBars ? 0 : Math.min(4, Math.max(0, (plotEnd - plotStart) / 20));
  const innerStart = plotStart + inset;
  const innerEnd = plotEnd - inset;
  const plotSpan = Math.max(1, innerEnd - innerStart);
  const domainSpan = Math.max(1e-9, domainMax - domainMin);
  const posForDate = (serial: number): number => {
    const frac = (serial - domainMin) / domainSpan;
    const adjusted = reversed ? 1 - frac : frac;
    return horizontal ? innerEnd - adjusted * plotSpan : innerStart + adjusted * plotSpan;
  };

  const orderedIndices = dateAxis.dates
    .map((d, index) => ({ d, index }))
    .filter(
      (entry): entry is { d: number; index: number } =>
        entry.d !== null && Number.isFinite(entry.d),
    )
    .sort((a, b) => a.d - b.d || a.index - b.index)
    .map((entry) => entry.index);

  const stepPx = unique.length >= 2 ? (minStep / domainSpan) * plotSpan : plotSpan / 3;
  const dateFormat =
    dateAxis.format && isDateFormat(dateAxis.format) ? dateAxis.format : "yyyy-mm-dd";
  const formatWith = (serial: number, fmt: string) =>
    displayNumber(serial, fmt, { date1904, generalWidth: 11 }).text;

  const tickSerials = buildDateTicks(
    rawMin,
    rawMax,
    date1904,
    dateAxis.majorUnit,
    dateAxis.majorTimeUnit,
  );
  let rawTicks = tickSerials.map((serial) => ({
    serial,
    pos: posForDate(serial),
    label: formatWith(serial, dateFormat),
  }));
  // When a coarse format such as `yyyy-mm` collapses daily ticks into one repeated string,
  // switch to `yyyy-mm-dd`; when labels change across periods, show each label once per change (#4925).
  if (rawTicks.length >= 2) {
    const distinctLabels = new Set(rawTicks.map((tick) => tick.label));
    if (distinctLabels.size === 1 && dateFormat !== "yyyy-mm-dd") {
      rawTicks = tickSerials.map((serial) => ({
        serial,
        pos: posForDate(serial),
        label: formatWith(serial, "yyyy-mm-dd"),
      }));
    } else if (distinctLabels.size < rawTicks.length) {
      rawTicks = rawTicks.filter(
        (tick, idx) => idx === 0 || tick.label !== rawTicks[idx - 1]?.label,
      );
    }
  }

  // Thin ticks cleanly when adjacent labels would collide.
  const ticks: { serial: number; pos: number; label: string }[] = [];
  for (const tick of rawTicks) {
    const prev = ticks[ticks.length - 1];
    if (!prev) {
      ticks.push(tick);
      continue;
    }
    const minDist = horizontal
      ? fontSize * 1.35
      : (chartTextWidth(prev.label, fontSize) + chartTextWidth(tick.label, fontSize)) / 2 + 8;
    if (Math.abs(tick.pos - prev.pos) >= minDist) ticks.push(tick);
  }

  const barWidthFor = (columnCount: number, stacked: boolean): number => {
    const count = Math.max(1, columnCount);
    if (stacked) {
      return Math.min(plotSpan / 6, Math.max(1, stepPx * 0.7));
    }
    const maxCluster = Math.min(plotSpan / 4, Math.max(count, stepPx * 0.8));
    return maxCluster / count;
  };

  return {
    domainMin,
    domainMax,
    minStep,
    stepPx,
    orderedIndices,
    posForDate,
    ticks,
    barWidthFor,
  };
}
