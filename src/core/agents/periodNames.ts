/**
 * The period a report or its source is for, as its name, its folder or its first lines give it:
 * "Sales Nov 2026", "销售数据 11月", "2026-11/Sales". Each month's files are named alike and hold
 * the same rows, so nothing else tells one month's from another's.
 */
import { type Period, periodsIn } from "./statedPeriods";

const MONTHS = [
  ...["january", "february", "march", "april", "may", "june", "july"],
  ...["august", "september", "october", "november", "december"],
];
const HAN = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
const HAN_MONTH = "(1[0-2]|0?[1-9]|十[一二]?|[一二三四五六七八九])";

const numberOf = (text: string) => (/^\d/.test(text) ? Number(text) : HAN.indexOf(text) + 1);
const monthOf = (word: string) =>
  `m${MONTHS.findIndex((name) => name.startsWith(word.slice(0, 3).toLowerCase())) + 1}`;

const SHORT_MONTH = "jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec";
/** What a name may give without its year. */
const PARTS: readonly (readonly [form: RegExp, part: (found: string) => string])[] = [
  [new RegExp(`(?<!\\p{L})(${MONTHS.join("|")}|${SHORT_MONTH})(?!\\p{L})`, "iu"), monthOf],
  [new RegExp(`(?<![\\d\\-–至到~]|十)${HAN_MONTH}\\s*月`, "u"), (found) => `m${numberOf(found)}`],
  [/(?<![\p{L}\d])q\s?([1-4])(?![\p{L}\d])/iu, (found) => `q${found}`],
  [/(?<![\p{L}\d])([1-4])q(?![\p{L}\d])/iu, (found) => `q${found}`],
  [/第?\s*([一二三四1-4])\s*季度/u, (found) => `q${numberOf(found)}`],
  [/(?<![\p{L}\d])h\s?([12])(?![\p{L}\d])/iu, (found) => `h${found}`],
  [/([上下])半年/u, (found) => (found === "上" ? "h1" : "h2")],
];

/** The period one name gives: its finest, with the year standing elsewhere in it. */
function periodOfName(name: string): Period | null {
  const text = name
    .normalize("NFKC")
    .replace(/_/g, " ")
    .replace(/(?<!\d)(20\d{2})(0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])?(?!\d)/g, "$1-$2");
  const { periods, rest } = periodsIn(text);
  const whole = periods.find(({ part }) => part !== undefined);
  if (whole) return whole;
  const year = periods.find((each) => each.year !== undefined)?.year;
  for (const [form, part] of PARTS) {
    const found = form.exec(rest)?.[1];
    if (found) return { ...(year !== undefined && { year }), part: part(found) };
  }
  return year === undefined ? null : { year };
}

/** The period of the folders a file is in, nearest first: "2026-11", or "11月" inside "2026". */
function periodOfFolders([nearest, above]: readonly string[]): Period | null {
  if (nearest === undefined) return null;
  const own = periodOfName(nearest);
  const outer = above === undefined ? null : periodOfName(above);
  if (own?.part && own.year === undefined) {
    return outer?.year === undefined ? own : { ...own, year: outer.year };
  }
  const month = /^(1[0-2]|0?[1-9])$/.exec(nearest.trim())?.[1];
  if (month && outer?.year !== undefined && !outer.part) {
    return { year: outer.year, part: `m${Number(month)}` };
  }
  return own ?? outer;
}

/** The period a file is for, by its name, or by its folder where the name leaves it out. */
export function periodOfFile(name: string, folders: readonly string[]): Period | null {
  const named = periodOfName(name);
  const around = periodOfFolders(folders);
  if (!named) return around;
  if (named.part) return named.year === undefined ? { ...named, ...yearOf(around) } : named;
  return around?.part && (around.year ?? named.year) === named.year
    ? { ...around, ...yearOf(named) }
    : named;
}

const yearOf = (period: Period | null) => (period?.year === undefined ? {} : { year: period.year });

const IN_A_LINE = new RegExp(
  `(?<!\\p{L}|\\b[Ss]ince\\s+)(${MONTHS.map((name) => `${name[0]?.toUpperCase()}${name.slice(1)}`).join("|")})(?!\\p{L})`,
  "gu",
);
const HAN_IN_A_LINE = new RegExp(
  `(?<![\\d\\-–至到~自从]|十)${HAN_MONTH}\\s*月(?!\\s*(?:\\d|以来|起|至|到|-|–|~))`,
  "gu",
);
/** "May we" and "March on" name no month. */
const ALSO_A_WORD = /^(?:May|March)$/;
const BEFORE_A_MONTH =
  /(?:^|\P{L})(?:in|on|of|for|to|from|than|with|by|until|and|versus|vs\.?|against|at)\s+$/iu;

/** The months a line names without their year, each the last such month up to `own`. */
function monthsIn(line: string, own: Period | undefined): Period[] {
  const months = [
    ...[...line.matchAll(IN_A_LINE)].flatMap(({ 1: month = "", index }) =>
      ALSO_A_WORD.test(month) && !BEFORE_A_MONTH.test(line.slice(0, index)) ? [] : [monthOf(month)],
    ),
    ...[...line.matchAll(HAN_IN_A_LINE)].map(({ 1: month = "" }) => `m${numberOf(month)}`),
  ];
  return months.map((part) => ({ part, ...yearOfMonth(part, own) }));
}

const monthNumber = ({ part }: Period): number | null =>
  part?.startsWith("m") ? Number(part.slice(1)) : null;

function yearOfMonth(part: string, own: Period | undefined): { year?: number } {
  if (own?.year === undefined) return {};
  const month = monthNumber(own);
  return { year: month !== null && Number(part.slice(1)) > month ? own.year - 1 : own.year };
}

const MONTH_BEFORE =
  /\b(?:last|previous|prior|preceding) month\b|\bmonth before\b|\bmonth[- ](?:on|over)[- ]month\b|\bMoM\b|上个?月|环比/i;
const YEAR_BEFORE =
  /\b(?:last|previous|prior) year\b|\byear (?:before|earlier|ago)\b|\byear[- ](?:on|over)[- ]year\b|\bYoY\b|去年|上年|同比/i;

function monthsAway(own: Period, away: number): Period | null {
  const month = monthNumber(own);
  if (month === null) return null;
  const at = month - 1 + away;
  const years = Math.floor(at / 12);
  return {
    part: `m${at - years * 12 + 1}`,
    ...(own.year !== undefined && { year: own.year + years }),
  };
}

const isMonthly = ({ part, day, unsure }: Period) => part !== undefined && !day && !unsure;

/** The periods a sentence of a text for `own` names, or compares with. */
export function periodsNamed(line: string, own: Period | undefined): Period[] {
  const { periods, rest } = periodsIn(line);
  const before = own && MONTH_BEFORE.test(line) ? monthsAway(own, -1) : null;
  const lastYear = own && YEAR_BEFORE.test(line) ? monthsAway(own, -12) : null;
  return distinct([
    ...periods.filter(isMonthly),
    ...monthsIn(rest, own),
    ...(before ? [before] : []),
    ...(lastYear ? [lastYear] : []),
  ]);
}

const same = (a: Period, b: Period) =>
  a.part === b.part && (a.year === undefined || b.year === undefined || a.year === b.year);

const distinct = (periods: readonly Period[]): Period[] =>
  periods.filter((each, at) => periods.findIndex((other) => same(other, each)) === at);

/**
 * The periods a text is for: what its file's name and folder say, and the first of its opening
 * lines that gives one. The two differ where a copy still carries last month's name or title.
 * Below the title a month without its year is mostly one the text compares with.
 */
export function periodsOfText(file: Period | null, begins: string): Period[] {
  for (const [at, line] of begins.split("\n").entries()) {
    const [stated] =
      at === 0 ? periodsNamed(line, file ?? undefined) : periodsIn(line).periods.filter(isMonthly);
    if (!stated) continue;
    if (!file) return [stated];
    return distinct([{ ...file, ...(same(file, stated) && yearOf(stated)) }, stated]);
  }
  return file ? [file] : [];
}

const QUARTER_OF = (month: number) => `q${Math.ceil(month / 3)}`;
const HALF_OF = (month: number) => `h${month <= 6 ? 1 : 2}`;

/** How `held`, the period a source is for, answers `asked`: 2 the same, 1 one that holds it, or 0. */
export function answers(held: Period, asked: Period): 0 | 1 | 2 {
  if (held.year !== undefined && asked.year !== undefined && held.year !== asked.year) return 0;
  if (held.part === asked.part) return held.part === undefined && held.year === undefined ? 0 : 2;
  if (held.part === undefined) return asked.year === undefined ? 0 : 1;
  const month = monthNumber(asked);
  if (month !== null) return [QUARTER_OF(month), HALF_OF(month)].includes(held.part) ? 1 : 0;
  const quarter = asked.part?.startsWith("q") ? Number(asked.part.slice(1)) : null;
  return quarter !== null && held.part === `h${quarter <= 2 ? 1 : 2}` ? 1 : 0;
}
