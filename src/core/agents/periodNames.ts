/**
 * The period a report or its source is for, as its name, its folder or its first lines give it:
 * "Sales Nov 2026", "销售数据 11月", "2026-11/Sales". Each month's files are named alike and hold
 * the same rows, so nothing else tells one month's from another's.
 */
import { memoized } from "../../shared/memo";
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

const inName = memoized(
  5_000,
  (name: string) => name,
  (name: string) =>
    periodsIn(
      name
        .normalize("NFKC")
        .replace(/_/g, " ")
        .replace(/(?<!\d)(20\d{2})(0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])?(?!\d)/g, "$1-$2"),
    ),
);

/** What a file's name says besides its period: the same for each month's file of one kind. */
export const nameWithoutPeriod = (name: string): string =>
  PARTS.reduce((rest, [form]) => rest.replace(form, " "), inName(name).rest)
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim()
    .toLowerCase();

/** The period one name gives: its finest, with the year standing elsewhere in it. */
function periodOfName(name: string): Period | null {
  const { periods, rest } = inName(name);
  const whole = periods.find(({ part }) => part !== undefined);
  if (whole) return whole;
  const year = periods.find((each) => each.year !== undefined)?.year;
  for (const [form, part] of PARTS) {
    const found = form.exec(rest)?.[1];
    if (found) return { ...(year !== undefined && { year }), part: part(found) };
  }
  return year === undefined ? null : { year };
}

/** How far up a month without its year still says what a file is for, not when someone worked. */
const FOLDERS_NEAR = 2;

/** The period of the folders a file is in, nearest first: "2026-11", or "11月" inside "2026". */
function periodOfFolders(folders: readonly string[]): Period | null {
  const periods = folders.map(periodOfName);
  const yearFrom = (at: number) => yearOf(periods.slice(at).find((each) => each?.year) ?? null);
  for (const [at, own] of periods.entries()) {
    if (own?.part) {
      const dated = { ...yearFrom(at + 1), ...own };
      if (at < FOLDERS_NEAR || dated.year !== undefined) return dated;
    }
    const month = /^(1[0-2]|0?[1-9])$/.exec(folders[at]?.trim() ?? "")?.[1];
    const outer = periods[at + 1];
    if (month && outer?.year !== undefined && !outer.part) {
      return { year: outer.year, part: `m${Number(month)}` };
    }
  }
  return periods.find((each) => each && !each.part) ?? null;
}

const FOR_A_YEAR =
  /(?<!\p{L})(?:annual|yearly|full[ -]year|year[ -]end|budget)(?!\p{L})|年度|全年|年报|年终|预算/iu;

/**
 * The period a file is for, by its name, or by its folder where the name leaves it out. A month's
 * folder says nothing of a name with only a year, as an annual report is written in "January",
 * unless `alike`, the folders of the files that share the name, hold another month's.
 */
export function periodOfFile(
  name: string,
  folders: readonly string[],
  alike: () => readonly (readonly string[])[] = () => [],
): Period | null {
  const named = periodOfName(name);
  const around = periodOfFolders(folders);
  if (named?.part) return named.year === undefined ? { ...named, ...yearOf(around) } : named;
  if (!around?.part) return named ?? around;
  if (FOR_A_YEAR.test(name)) return named;
  if (!named) return around;
  const ofAnother = (folders: readonly string[]) => {
    const part = periodOfFolders(folders)?.part;
    return part !== undefined && part !== around.part;
  };
  return (around.year ?? named.year) === named.year && alike().some(ofAnother)
    ? { ...around, ...yearOf(named) }
    : named;
}

const yearOf = (period: Period | null) => (period?.year === undefined ? {} : { year: period.year });

const capital = (name: string) => `${name[0]?.toUpperCase()}${name.slice(1)}`;
const SHORT_IN_A_LINE = "Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec";
const IN_A_LINE = new RegExp(
  `(?<!\\p{L}|\\b[Ss]ince\\s+)(?:(${MONTHS.map(capital).join("|")})(?!\\p{L})|(${SHORT_IN_A_LINE})\\.)`,
  "gu",
);
const HAN_IN_A_LINE = new RegExp(
  `(?<![\\d\\-–至到~自从]|十)${HAN_MONTH}\\s*月(?!\\s*(?:\\d|以来|起|至|到|-|–|~))`,
  "gu",
);
const LONGER_IN_A_LINE: readonly (readonly [form: RegExp, part: (found: string) => string])[] = [
  [/(?<![\p{L}\d]|\b[Ss]ince\s+)Q([1-4])(?![\p{L}\d])/gu, (found) => `q${found}`],
  [/(?<![\p{L}\d]|\b[Ss]ince\s+)H([12])(?![\p{L}\d])/gu, (found) => `h${found}`],
  [/(?<![自从至到])第?([一二三四1-4])季度(?!以来|起|至|到)/gu, (found) => `q${numberOf(found)}`],
  [/(?<![自从至到])([上下])半年(?!以来|起)/gu, (found) => (found === "上" ? "h1" : "h2")],
];
/** "May we" and "March on" name no month. */
const ALSO_A_WORD = /^(?:May|March)$/;
const BEFORE_A_MONTH =
  /(?:^|\P{L})(?:in|on|of|for|to|from|than|with|by|until|and|versus|vs\.?|against|at)\s+$/iu;

/** The months, quarters and halves a line names without their year. */
function partsIn(line: string): string[] {
  return [
    ...[...line.matchAll(IN_A_LINE)].flatMap(({ 1: full, 2: short = "", index }) =>
      full && ALSO_A_WORD.test(full) && !BEFORE_A_MONTH.test(line.slice(0, index))
        ? []
        : [monthOf(full ?? short)],
    ),
    ...[...line.matchAll(HAN_IN_A_LINE)].map(({ 1: month = "" }) => `m${numberOf(month)}`),
    ...LONGER_IN_A_LINE.flatMap(([form, part]) =>
      [...line.matchAll(form)].map(({ 1: found = "" }) => part(found)),
    ),
  ];
}

const MONTHS_LONG = { m: 1, q: 3, h: 6 };
/** The first month of a part, and its last. */
export function monthsOf(part: string): readonly [first: number, last: number] {
  const long = MONTHS_LONG[part[0] as keyof typeof MONTHS_LONG];
  const last = Number(part.slice(1)) * long;
  return [last - long + 1, last];
}

const monthNumber = ({ part }: Period): number | null =>
  part?.startsWith("m") ? Number(part.slice(1)) : null;

/** `part` in the year a text for `own` means by it: the last one begun, as a December in January. */
export function partFor(part: string, own: Period | undefined): Period {
  if (own?.year === undefined) return { part };
  const ends = own.part ? monthsOf(own.part)[1] : 12;
  return { year: monthsOf(part)[0] > ends ? own.year - 1 : own.year, part };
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

/** The parts a line names, each in the year the line states before it, or else by `own`. */
function partsNamed(line: string, own: Period | undefined): Period[] {
  const { periods } = periodsIn(line);
  const [year] = periods;
  const at =
    year?.part === undefined && !year?.unsure && periods.length === 1
      ? line.indexOf(String(year?.year))
      : -1;
  const said = (text: string, by: Period | undefined) =>
    partsIn(periodsIn(text).rest).map((part) => partFor(part, by));
  return at < 0
    ? said(line, own)
    : [...said(line.slice(0, at), own), ...said(line.slice(at), year)];
}

/** The periods a sentence of a text for `own` names, or compares with. */
export function periodsNamed(line: string, own: Period | undefined): Period[] {
  const { periods } = periodsIn(line);
  const ofYear = own?.year !== undefined && own.part === undefined;
  const parts = [...periods.filter(isMonthly), ...partsNamed(line, own)];
  // A year's report has no month of its own: "12月环比增长" there is against November.
  const [only, ...others] = ofYear ? parts.filter((each) => monthNumber(each) !== null) : [];
  const from = ofYear ? (others.length === 0 ? only : undefined) : own;
  const before = from && MONTH_BEFORE.test(line) ? monthsAway(from, -1) : null;
  const yearBefore = ofYear ? { year: (own.year ?? 0) - 1 } : own && monthsAway(own, -12);
  const lastYear = YEAR_BEFORE.test(line) ? yearBefore : null;
  return distinct([
    ...periods.filter((each) => isMonthly(each) || (ofYear && !each.part && !each.unsure)),
    ...partsNamed(line, own),
    ...(before ? [before] : []),
    ...(lastYear ? [lastYear] : []),
  ]);
}

const same = (a: Period, b: Period) =>
  a.part === b.part && (a.year === undefined || b.year === undefined || a.year === b.year);

const distinct = (periods: readonly Period[]): Period[] =>
  periods.filter((each, at) => periods.findIndex((other) => same(other, each)) === at);

const yearsIn = (title: string): Period[] =>
  periodsIn(title).periods.flatMap(({ year, part }) => (year && !part ? [{ year }] : []));

/** The period the first of a text's opening lines gives that names one. */
function periodStated(begins: string, by: Period | undefined): Period | undefined {
  for (const [at, line] of begins.split("\n").entries()) {
    const [stated] =
      at === 0
        ? [...periodsNamed(line, by), ...yearsIn(line)]
        : periodsIn(line).periods.filter(isMonthly);
    if (stated) return stated;
  }
  return undefined;
}

/**
 * The periods a text is for, the likeliest first: what its file's name says, what its opening lines
 * say, and its folder. Two months differ where a copy still carries last month's name or title.
 * Below the title a month without its year is mostly one the text compares with.
 */
export function periodsOfText(
  name: string,
  folders: readonly string[],
  begins: string,
  alike: () => readonly (readonly string[])[] = () => [],
): Period[] {
  const file = periodOfFile(name, folders, alike);
  const named = periodOfName(name);
  const stated = periodStated(begins, file ?? undefined);
  if (!stated) return file ? [file] : [];
  if (!file) return [stated];
  if (!stated.part) return [named?.part ? { ...yearOf(stated), ...file } : (named ?? stated)];
  const dated = { ...file, ...(same(file, stated) && yearOf(stated)) };
  return distinct(named ? [dated, stated] : [stated, dated]);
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
