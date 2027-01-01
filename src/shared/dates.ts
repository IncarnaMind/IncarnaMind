import type { Language } from "../core/language";

/** An ISO 8601 string, a Date, or milliseconds since 1970. */
export type Moment = Date | string | number;

export interface DateOptions {
  /** What counts as today and as this year. The clock's when left out. */
  now?: Date;
  /** The zone to show the moment in. The computer's when left out. */
  timeZone?: string;
  /** A 12-hour clock. What the system asks for when left out. */
  twelveHour?: boolean;
}

/*
 * One style per language for every date the interface shows. English follows
 * en-GB; the year is left out when it is this year, except in Date. A moment
 * that isn't a date gives "". Exports keep the date rules of their citation style.
 *
 *   Day            12 October          10月12日
 *   Long day       Monday 12 October   10月12日 星期一
 *   Date           12 Oct 2026         2026年10月12日
 *   Date and time  12 Oct 2026, 15:20  2026年10月12日 15:20
 *   Time           15:20               15:20
 */

const LOCALES: Record<Language, string> = { en: "en-GB", "zh-CN": "zh-CN" };
const BETWEEN_DAY_AND_TIME: Record<Language, string> = { en: ", ", "zh-CN": " " };

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The computer's time zone as it is now, told by its offsets in winter and summer: a formatter
 * keeps the zone it was made in, so one is made again once the User's zone changes.
 */
const zoneNow = () =>
  `${new Date(2026, 0, 1).getTimezoneOffset()}/${new Date(2026, 6, 1).getTimezoneOffset()}`;

function formatterFor(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${options.timeZone ?? zoneNow()}|${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, found);
  }
  return found;
}

const twelveHourByLocale = new Map<string, boolean>();

/** Whether a locale writes its clock in 12 hours: "en-US" does, "en-GB" and "zh-CN" don't. */
export function usesTwelveHour(locale?: string): boolean {
  const key = locale ?? "";
  const cached = twelveHourByLocale.get(key);
  if (cached !== undefined) return cached;
  const cycle = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle;
  const result = cycle === "h11" || cycle === "h12";
  twelveHourByLocale.set(key, result);
  return result;
}

const toDate = (moment: Moment): Date => (moment instanceof Date ? moment : new Date(moment));

function calendarOf(date: Date, timeZone: string | undefined): string {
  return formatterFor("en-GB", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone,
  }).format(date);
}

const yearOf = (date: Date, timeZone: string | undefined): string =>
  formatterFor("en-GB", { year: "numeric", timeZone }).format(date);

function format(
  moment: Moment,
  language: Language,
  options: DateOptions,
  shape: Intl.DateTimeFormatOptions,
  yearUnlessThisYear = false,
): string {
  const date = toDate(moment);
  if (Number.isNaN(date.getTime())) return "";
  const { timeZone } = options;
  const withYear =
    yearUnlessThisYear && yearOf(date, timeZone) !== yearOf(options.now ?? new Date(), timeZone);
  return formatterFor(LOCALES[language], {
    ...shape,
    ...(withYear ? { year: "numeric" } : {}),
    timeZone,
  }).format(date);
}

/** "12 October", "10月12日". */
export function formatDay(moment: Moment, language: Language, options: DateOptions = {}): string {
  return format(moment, language, options, { day: "numeric", month: "long" });
}

/** A source date with the full month and year; an invalid date throws. */
export function formatLongDate(
  moment: Moment,
  language: Language,
  options: DateOptions = {},
): string {
  return formatterFor(LOCALES[language], {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: options.timeZone,
  }).format(toDate(moment));
}

/** "12 Oct 2026", "2026年10月12日": always with the year. */
export function formatDate(moment: Moment, language: Language, options: DateOptions = {}): string {
  return format(moment, language, options, { day: "numeric", month: "short", year: "numeric" });
}

/** A date in a column: "12 Oct", "10月12日" this year, else as Date. */
export function formatShortDate(
  moment: Moment,
  language: Language,
  options: DateOptions = {},
): string {
  return format(moment, language, options, { day: "numeric", month: "short" }, true);
}

/** "Monday 12 October", "10月12日 星期一": a day named in full; with the year when it isn't this one. */
export function formatLongDay(
  moment: Moment,
  language: Language,
  options: DateOptions = {},
): string {
  const date = toDate(moment);
  if (Number.isNaN(date.getTime())) return "";
  const day = format(date, language, options, { day: "numeric", month: "long" }, true);
  const weekday = format(date, language, options, { weekday: "long" });
  return language === "zh-CN" ? `${day} ${weekday}` : `${weekday} ${day}`;
}

/** "October 2026", "2026年10月": a date known to the month. */
export function formatMonth(moment: Moment, language: Language, options: DateOptions = {}): string {
  return format(moment, language, options, { month: "long", year: "numeric" });
}

/** "2026", "2026年": a date known to the year. */
export function formatYear(moment: Moment, language: Language, options: DateOptions = {}): string {
  return format(moment, language, options, { year: "numeric" });
}

/** "15:20", or "3:20 pm" ("下午3:20") when the system asks for a 12-hour clock. */
export function formatTime(moment: Moment, language: Language, options: DateOptions = {}): string {
  const twelveHour = options.twelveHour ?? usesTwelveHour();
  return format(moment, language, options, {
    hour: twelveHour ? "numeric" : "2-digit",
    minute: "2-digit",
    hourCycle: twelveHour ? "h12" : "h23",
  });
}

/** "12 Oct 2026, 15:20", "2026年10月12日 15:20", whenever it was: for a record of when something was. */
export function formatFullDateTime(
  moment: Moment,
  language: Language,
  options: DateOptions = {},
): string {
  const date = toDate(moment);
  if (Number.isNaN(date.getTime())) return "";
  return `${formatDate(date, language, options)}${BETWEEN_DAY_AND_TIME[language]}${formatTime(date, language, options)}`;
}

/** "12 Oct, 15:20", "10月12日 15:20" this year, else with the year: today's too. */
export function formatShortDateTime(
  moment: Moment,
  language: Language,
  options: DateOptions = {},
): string {
  const date = toDate(moment);
  if (Number.isNaN(date.getTime())) return "";
  return `${formatShortDate(date, language, options)}${BETWEEN_DAY_AND_TIME[language]}${formatTime(date, language, options)}`;
}

/** "12 Oct 2026, 15:20"; "12 Oct, 15:20" this year; the time alone today. */
export function formatDateTime(
  moment: Moment,
  language: Language,
  options: DateOptions = {},
): string {
  const date = toDate(moment);
  if (Number.isNaN(date.getTime())) return "";
  const now = options.now ?? new Date();
  return calendarOf(date, options.timeZone) === calendarOf(now, options.timeZone)
    ? formatTime(date, language, options)
    : formatShortDateTime(date, language, { ...options, now });
}

/**
 * How many days of the User's calendar `moment` falls after `from`: 0 the same day, 1 the next, -1
 * the one before. Read in the computer's time zone as it is when asked, so a change of zone while
 * the app runs counts, and by calendar days, so a day of 23 or 25 hours is one.
 */
export function daysAfter(moment: Moment, from: Moment = new Date()): number {
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((day(toDate(moment)) - day(toDate(from))) / 86_400_000);
}

export function partOfDay(now: Date): "morning" | "afternoon" | "evening" {
  const hour = now.getHours();
  return hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
}

/** Local calendar day and timezone offset key so midnight and zone switches are both noticed. */
export const dayZoneKey = (date: Date): string =>
  `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}@${date.getTimezoneOffset()}`;
