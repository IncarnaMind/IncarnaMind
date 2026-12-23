/**
 * The periods a text states, whichever way it writes them (#5038): "March 2026", "Mar-26",
 * "03/2026", "2026-03" and "2026年3月" are one month, "Q1 2026", "1Q26" and "2026年第一季度" one
 * quarter. A sentence and the row of a sheet it is about seldom write a period alike.
 */
export interface Period {
  /** None where a cell gives only the month or quarter, its year standing elsewhere. */
  year?: number;
  /** "m3", "q1" or "h1"; none for a whole year. */
  part?: string;
  /** A day of the month `part` names. */
  day?: number;
  /** A bare number that may be a year or a count, as in "2026 orders" (#5038). */
  unsure?: true;
}

const MONTH_NAMES = [
  ...["january", "february", "march", "april", "may", "june", "july"],
  ...["august", "september", "october", "november", "december"],
];
const CHINESE_NUMERALS = [
  "一",
  "二",
  "三",
  "四",
  "五",
  "六",
  "七",
  "八",
  "九",
  "十",
  "十一",
  "十二",
];
const ORDINALS = ["first", "second", "third", "fourth", "1st", "2nd", "3rd", "4th"];

const MONTH_NAME =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const MONTH = `(?<month>${MONTH_NAME})`;
const MONTH_NUMBER = "(?<m>1[0-2]|0?[1-9])";
const HAN_MONTH = "(?<m>1[0-2]|0?[1-9]|十[一二]?|[一二三四五六七八九])";
const DAY = "(?<d>3[01]|[12]\\d|0?[1-9])";
const YEAR = "(?<y>(?:19|20)\\d{2})";
const SHORT_YEAR = "(?<yy>\\d{2})";
const FISCAL = "(?:(?:fy|cy|fiscal(?:\\s+year)?)\\s?['’]?)";
const QUARTER = "(?<q>[1-4])";
const HAN_QUARTER = "(?<q>[一二三四1-4])";
const HALF = "(?<h>[12])";
const TO = "\\s*(?:-|–|—|~|～|至|到|to|through|until)\\s*";

function standing(form: string): RegExp {
  return new RegExp(`(?<![a-z\\d]|\\d[.,/-]|[£$€¥]\\s?)(?:${form})(?![a-z\\d%]|[.,/-]\\d)`, "giu");
}

/** Finest first, each read out of the text before the next: a date's year is no year of its own. */
const FORMS = [
  `${YEAR}([-/.])${MONTH_NUMBER}\\2${DAY}`,
  `${YEAR}\\s*年\\s*${HAN_MONTH}\\s*月\\s*${DAY}\\s*[日号]`,
  `${DAY}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH},?\\s+${YEAR}`,
  `${MONTH}\\s+${DAY}(?:st|nd|rd|th)?,?\\s+${YEAR}`,
  // Day or month first can't be told, and a span of months is no one month: read out, not taken.
  "\\d{1,2}([-/.])\\d{1,2}\\1(?:\\d{4}|\\d{2})",
  `${MONTH_NAME}(?:\\s+(?:19|20)\\d{2})?${TO}${MONTH_NAME}(?:\\s+(?:19|20)\\d{2})?`,
  `(?:(?:19|20)\\d{2}\\s*年\\s*)?\\d{1,2}\\s*月?${TO}\\d{1,2}\\s*月`,
  `${MONTH}[\\s,'’/-]*${YEAR}`,
  `${MONTH}(?:\\s?['’]|[-/])?${SHORT_YEAR}`,
  `${YEAR}[\\s/-]*${MONTH}`,
  `${YEAR}\\s*年\\s*${HAN_MONTH}\\s*月份?`,
  `${YEAR}[-/.](?<m>1[0-2]|0[1-9])`,
  `${YEAR}/${MONTH_NUMBER}`,
  `${MONTH_NUMBER}[-/]${YEAR}`,
  `q\\s?${QUARTER}[\\s,'’./-]*${FISCAL}?${YEAR}`,
  `q\\s?${QUARTER}\\s?(?:['’/-]|${FISCAL})${SHORT_YEAR}`,
  `${FISCAL}?${YEAR}[\\s./-]*q\\s?${QUARTER}`,
  `${FISCAL}?${SHORT_YEAR}\\s?-?q${QUARTER}`,
  `${QUARTER}q\\s?['’]?${FISCAL}?${YEAR}`,
  `${QUARTER}q\\s?['’]?${FISCAL}?${SHORT_YEAR}`,
  `(?<nth>${ORDINALS.join("|")})\\s+(?<span>quarter|half)(?:\\s+of)?,?\\s+${FISCAL}?\\s*${YEAR}`,
  `${YEAR}\\s*年度?\\s*第?\\s*${HAN_QUARTER}\\s*季度?`,
  `h\\s?${HALF}[\\s,'’./-]*${FISCAL}?${YEAR}`,
  `${FISCAL}?${YEAR}[\\s./-]*h\\s?${HALF}`,
  `${HALF}h\\s?['’]?${FISCAL}?${YEAR}`,
  `${YEAR}\\s*年度?\\s*(?<half>[上下])半年`,
  // A year that runs over two calendar years is neither.
  `${FISCAL}?(?:19|20)\\d{2}[-–/](?:\\d{4}|\\d{2})`,
  `${FISCAL}${YEAR}`,
  `${FISCAL}${SHORT_YEAR}`,
  `${YEAR}\\s*(?:年度?|财年)`,
].map(standing);
const BARE_YEAR = standing(YEAR);
/** A whole cell that names a month, quarter or half and leaves its year out. */
const WITHOUT_YEAR = [
  MONTH,
  `${HAN_MONTH}\\s*月份?`,
  `q\\s?${QUARTER}`,
  `第?\\s*${HAN_QUARTER}\\s*季度?`,
  `h\\s?${HALF}`,
].map((form) => new RegExp(`^(?:${form})$`, "iu"));

const numberOf = (text: string): number =>
  /^\d/.test(text) ? Number(text) : CHINESE_NUMERALS.indexOf(text) + 1;

type Found = Record<string, string | undefined>;

function partOf({ month, m, q, h, half, nth, span }: Found): string | undefined {
  if (month)
    return `m${MONTH_NAMES.findIndex((n) => n.startsWith(month.slice(0, 3).toLowerCase())) + 1}`;
  if (m) return `m${numberOf(m)}`;
  if (q) return `q${numberOf(q)}`;
  if (h) return `h${h}`;
  if (half) return half === "上" ? "h1" : "h2";
  if (!nth) return undefined;
  const at = (ORDINALS.indexOf(nth.toLowerCase()) % 4) + 1;
  return span?.toLowerCase() === "half" ? `h${at}` : `q${at}`;
}

function periodOf(found: Found): Period | null {
  const part = partOf(found);
  const year = found.y ? Number(found.y) : found.yy ? 2000 + Number(found.yy) : undefined;
  if (year === undefined && part === undefined) return null;
  return {
    ...(year !== undefined && { year }),
    ...(part !== undefined && { part }),
    ...(found.d && { day: Number(found.d) }),
  };
}

const COUNTED =
  /^\s*[多余]?(?:名|人(?![员力事均])|位|家|个|件|台|套|份|户(?!外)|吨|公里|千米|米|元(?!旦)|万|亿|次(?![年月])|天|辆|笔|箱|股(?![东权份本])|[公千]?[斤克]|平方|美元|港元|英镑|欧元|小时|分钟|倍)|^\s?(?:kg|km|m²|m2|sqm|sq|mm|cm|tonnes?|tons?|kilograms?|kilomet(?:er|re)s?|met(?:er|re)s?|miles?|lit(?:er|re)s?|hectares?|acres?|hours?|days?|minutes?|pounds|dollars|euros|yuan)(?![a-z])/iu;
const BEFORE_A_YEAR =
  /(?<![a-z])(?:in|since|during|until|till|before|after|year|early|late|mid)[\s-]+$/i;
const BEFORE_A_NOUN =
  /^\s*\p{Script=Han}|^\s+(?!(?:the|an?|was|were|is|are|it|its|we|our|they|and|to|from|with|than|as|but|or|at|on|for|of|by|when|while|which)(?![a-z]))[a-z]/iu;

/** What a bare number from 1900 to 2099 is, by what stands on either side of it. */
function bareYear(before: string, after: string): "year" | "count" | "unsure" {
  if (COUNTED.test(after)) return "count";
  if (`${before}${after}`.trim() === "") return "year";
  return BEFORE_A_YEAR.test(before) && !BEFORE_A_NOUN.test(after) ? "year" : "unsure";
}

/** The periods `text` states, and `text` without them. */
export function periodsIn(text: string): { periods: Period[]; rest: string } {
  const periods: Period[] = [];
  let rest = text.normalize("NFKC");
  for (const form of FORMS) {
    rest = rest.replace(form, (...args) => {
      const groups = args.at(-1) as Found | string;
      const period = typeof groups === "string" ? null : periodOf(groups);
      if (period) periods.push(period);
      return " ";
    });
  }
  const whole = rest;
  rest = whole.replace(BARE_YEAR, (year: string, _group, at: number) => {
    const is = bareYear(whole.slice(0, at), whole.slice(at + year.length));
    if (is === "count") return year;
    periods.push({ year: Number(year), ...(is === "unsure" && { unsure: true }) });
    return " ";
  });
  return { periods, rest };
}

/** The one period a sheet's cell names, without its year where the cell leaves it out. */
export function periodOfCell(cell: string): Period | null {
  const text = cell.normalize("NFKC").trim();
  if (text === "") return null;
  for (const form of WITHOUT_YEAR) {
    const groups = form.exec(text)?.groups;
    if (groups) return periodOf(groups);
  }
  const { periods } = periodsIn(text);
  return periods.length === 1 ? (periods[0] ?? null) : null;
}

const YEAR_CELL = /^(?:19|20)\d{2}$/;
const OF_TIME = /year|period|date|quarter|month|(?<![a-z])[fc]y|[年月日期]|季度|时间/i;

/**
 * Which of a row's cells hold a count that only looks like a year, such as 2026 under "Employees":
 * the column's heading says so. Years that follow each other head columns of their own.
 */
export function countsLikeYears(
  cells: readonly string[],
  headings: readonly string[] | undefined,
): boolean[] {
  const years = cells.filter((cell) => YEAR_CELL.test(cell.trim())).map(Number);
  const [first = 0, second = 0] = years;
  const run =
    years.length > 1 &&
    Math.abs(second - first) === 1 &&
    years.every((year, at) => year === first + at * (second - first));
  return cells.map((cell, at) => {
    const heading = headings?.[at] ?? "";
    return (
      !run &&
      YEAR_CELL.test(cell.trim()) &&
      /\p{L}/u.test(heading) &&
      !OF_TIME.test(heading) &&
      periodOfCell(heading) === null
    );
  });
}

/** The words a sheet may write `period` in, as a search looks for them. */
export function wordsOfPeriod({ year, part }: Period): string {
  const full = String(year ?? "");
  const short = full.slice(2);
  const at = Number(part?.slice(1));
  if (part?.startsWith("m")) {
    const name = MONTH_NAMES[at - 1] ?? "";
    const two = String(at).padStart(2, "0");
    return `${name} ${name.slice(0, 3)} ${name.slice(0, 3)}${short} ${full} ${full}.${two} ${two} ${at} ${short}`;
  }
  if (part) {
    const [letter] = part;
    return `${part} ${at}${letter} ${full} ${full}${part} ${at}${letter}${short} ${short}${part} ${short}`;
  }
  return `${full} fy${full} fy${short}`;
}

const lastDayOf = (year: number, part: string): number =>
  new Date(Date.UTC(year, Number(part.slice(1)), 0)).getUTCDate();

/**
 * Whether `cell` names `period`, its year where the cell gives none being `year`. A workbook keeps
 * the month its cell shows as a date, the month's first day or its last.
 */
export function namesPeriod(cell: Period, period: Period, year: number | undefined): boolean {
  if ((cell.year ?? year) !== period.year || cell.part !== period.part) return false;
  if (cell.day === undefined || cell.day === period.day) return true;
  if (period.day !== undefined || period.year === undefined || period.part === undefined)
    return false;
  return cell.day === 1 || cell.day === lastDayOf(period.year, period.part);
}
