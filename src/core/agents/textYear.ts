/** When the year a text counts by begins, as in "Our financial year runs from April to March". */
import { monthsOf } from "./periodNames";
import { type Period, periodsIn } from "./statedPeriods";

export interface YearOfText {
  /** The month it begins in, 1 for a calendar year. */
  readonly starts: number;
  /** How many years before the one it is named for it begins: FY26 mostly begins in 2025. */
  readonly before: 0 | 1;
}

const CALENDAR: YearOfText = { starts: 1, before: 0 };
const FINANCIAL = /(?<!\p{L})(?:FY\s?['’]?\d|(?:financial|fiscal)\s+year)|财年|财政年度|会计年度/iu;

const NAMES =
  "january|february|march|april|may|june|july|august|september|october|november|december";
const BEGINNINGS = NAMES.split("|").map((name) => name.slice(0, 3));
const HAN = "一二三四五六七八九十";
const DAY = "(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?";
const RUNS = [
  `(?<from>${NAMES})\\s*(?<year>\\d{4})?\\s*(?:to|until|through|[-–—])\\s*(?:the\\s+)?(?:end\\s+of\\s+)?${DAY}(?<to>${NAMES})`,
  "(?:(?<year>\\d{4})\\s*年\\s*)?(?<from>1[0-2]|[1-9]|十[一二]?|[一二三四五六七八九])\\s*月(?:1日|1号)?\\s*(?:至|到|[-–—~～])\\s*(?:\\d{4}\\s*年|次年|翌年|第二年)?\\s*(?<to>1[0-2]|[1-9]|十[一二]?|[一二三四五六七八九])\\s*月",
].map((form) => new RegExp(form, "iu"));

function monthNumber(text: string): number {
  if (/^\d/.test(text)) return Number(text);
  const named = BEGINNINGS.indexOf(text.slice(0, 3).toLowerCase());
  if (named >= 0) return named + 1;
  return text.length === 1 ? HAN.indexOf(text) + 1 : 10 + HAN.indexOf(text[1] ?? "") + 1;
}

export const countsFinancially = (line: string): boolean => FINANCIAL.test(line);

export function yearOfText(begins: string): YearOfText | null {
  for (const line of begins.split("\n").filter(countsFinancially)) {
    for (const form of RUNS) {
      const found = form.exec(line);
      const { from = "", to = "", year } = found?.groups ?? {};
      if (!found) continue;
      const starts = monthNumber(from);
      if ((monthNumber(to) - starts + 12) % 12 !== 11) continue;
      const named = periodsIn(line.replace(found[0], " ")).periods.find(({ part }) => !part)?.year;
      const same = year !== undefined && named === Number(year);
      return { starts, before: starts === 1 || same ? 0 : 1 };
    }
  }
  return countsFinancially(begins) ? null : CALENDAR;
}

/** The months of `period`, each as its number counted from the year 0. */
export function monthsIn({ year, part }: Period, { starts, before }: YearOfText): number[] {
  if (year === undefined) return [];
  if (part?.startsWith("m")) return [year * 12 + Number(part.slice(1)) - 1];
  const [first, last] = part ? monthsOf(part) : [1, 12];
  const start = (year - before) * 12 + starts - 1;
  return Array.from({ length: last - first + 1 }, (_, at) => start + first - 1 + at);
}
