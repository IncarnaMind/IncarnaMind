/**
 * The numbers a text gives its clauses, sections, articles, annexes and tables, and the ones a
 * sentence names (#5090): only what is plain from the numbering itself, never from the wording.
 */
import { LIST_NUMBER_END } from "./listNumbers";

export interface NamedNumber {
  /** The word before it, one for all its forms ("clause" of "Clauses", "条" of "第四条"). */
  word: string;
  /** "4", "2.3" or "A": Chinese and Roman numerals as digits. */
  number: string;
  chinese: boolean;
}

/** A line's own number: `word` null for a bare "4." or "四、". */
export interface LineNumber extends Omit<NamedNumber, "word"> {
  word: string | null;
  /** Where the line's own words start. */
  end: number;
}

/** Words whose number a text may write alone, as "4." or "四、". */
const COUNTED = new Set(["clause", "section", "article", "chapter", "条", "章", "节"]);

const WORDS: Readonly<Record<string, readonly string[]>> = {
  clause: ["clause", "clauses"],
  section: ["section", "sections", "§§", "§"],
  article: ["article", "articles"],
  chapter: ["chapter", "chapters"],
  annex: ["annex", "annexe", "annexes"],
  appendix: ["appendix", "appendices"],
  schedule: ["schedule", "schedules"],
  exhibit: ["exhibit", "exhibits"],
  table: ["table", "tables"],
};

const wordOf = (written: string): string =>
  Object.keys(WORDS).find((word) => WORDS[word]?.includes(written.toLowerCase())) ?? written;

// Small, capitalised or in capitals; the letter after it ("Annex A") is always a capital.
const EN_WORD = Object.values(WORDS)
  .flat()
  .flatMap((form) => [form, form.charAt(0).toUpperCase() + form.slice(1), form.toUpperCase()])
  .sort((a, b) => b.length - a.length)
  .join("|");

const DIGITS = "\\d{1,3}(?:\\.\\d{1,3})*";
const EN_NUMBER = `(?:${DIGITS}(?:-\\d{1,3})?|[IVXLC]{1,7}|[A-Z])(?:\\([A-Za-z0-9]{1,4}\\))*(?![\\p{L}\\d%])`;
const ZH_NUMBER = `(?:${DIGITS}|[〇零一二两三四五六七八九十百]{1,7})`;

const ROMAN: Readonly<Record<string, number>> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
const romanNumber = (text: string): number =>
  [...text].reduce((total, letter, at) => {
    const value = ROMAN[letter] ?? 0;
    return total + (value < (ROMAN[text[at + 1] ?? ""] ?? 0) ? -value : value);
  }, 0);

const CHINESE_DIGITS = "零一二三四五六七八九";
function chineseNumber(text: string): number {
  let total = 0;
  let digit = 0;
  for (const each of text.replaceAll("〇", "零").replaceAll("两", "二")) {
    const unit = each === "百" ? 100 : each === "十" ? 10 : 0;
    if (unit === 0) digit = CHINESE_DIGITS.indexOf(each);
    else {
      total += (digit || 1) * unit;
      digit = 0;
    }
  }
  return total + digit;
}

function numberOf(word: string | null, written: string): string {
  const own = written.replace(/\(.*$/u, "").trim();
  if (/^[〇零一二两三四五六七八九十百]+$/u.test(own)) return String(chineseNumber(own));
  // An annex's "C" is a letter, and its "I" may be one.
  const counts = word !== null && (COUNTED.has(word) || word === "table");
  return counts && /^[IVXLC]+$/u.test(own) ? String(romanNumber(own)) : own;
}

const plain = (text: string) => text.normalize("NFKC");

const ZH_COUNTED_LINE = new RegExp(
  `^第\\s*(${ZH_NUMBER})\\s*([条章节])(?=[\\s:.、【(《]|$)(?!\\s*[、,和及与或至到]\\s*第)`,
  "u",
);
const ZH_NAMED_LINE = new RegExp(
  `^(附件|附录|附表|表)\\s*(${ZH_NUMBER}(?:-\\d{1,3})?|[A-Z])(?=[\\s:.、(《]|$)(?!\\s*(?:、\\s*(?:附|表)|显示|列出|给出|汇总|说明))`,
  "u",
);
const ZH_BARE_LINE = /^([一二三四五六七八九十]{1,3})\s*、/u;
// A small letter after it goes on with a sentence: "Table 3 shows".
const EN_NAMED_LINE = new RegExp(
  `^(${EN_WORD})\\s*(${EN_NUMBER})(?=\\s*$|\\s*[.:]\\s|\\s*[.:]$|\\s*[-–—]\\s|\\s+[\\p{Lu}"“])`,
  "u",
);
const BARE_LINE = new RegExp(`^(${DIGITS})([.:、]?)(\\s*)`, "u");
const ZH_UNIT = /^[万亿千百元倍年月日天个人页份家%]/u;

function typedNumber(line: string): LineNumber | null {
  const zh = ZH_COUNTED_LINE.exec(line);
  if (zh) {
    const [all, number = "", word = ""] = zh;
    return { word, number: numberOf(word, number), chinese: true, end: all.length };
  }
  const named = ZH_NAMED_LINE.exec(line) ?? EN_NAMED_LINE.exec(line);
  if (named) {
    const [all, written = "", number = ""] = named;
    const word = wordOf(written);
    return { word, number: numberOf(word, number), chinese: false, end: all.length };
  }
  const counted = ZH_BARE_LINE.exec(line);
  if (counted) {
    const [all, number = ""] = counted;
    return { word: null, number: numberOf(null, number), chinese: true, end: all.length };
  }
  const bare = BARE_LINE.exec(line);
  if (!bare) return null;
  const [all, number = "", stop, space] = bare;
  const rest = line.slice(all.length);
  const nested = number.includes(".");
  const starts = /^[\p{Lu}"“]/u.test(rest) || (nested && /^\p{Script=Han}/u.test(rest));
  const isNumber =
    rest === "" ||
    (stop !== "" && (space !== "" || /^\p{Script=Han}/u.test(rest))) ||
    (space !== "" && starts) ||
    (nested && starts);
  if (!isNumber || ZH_UNIT.test(rest)) return null;
  return { word: null, number, chinese: false, end: all.length };
}

/** `drawn`: the number a list draws before the line, which its words don't hold. */
export function lineNumberOf(line: string, drawn?: string): LineNumber | null {
  const end = line.indexOf(LIST_NUMBER_END);
  const marker = drawn ?? (end > 0 && end <= 30 ? line.slice(0, end) : undefined);
  if (marker === undefined) return typedNumber(plain(line));
  const read = typedNumber(plain(marker).trim());
  return read && { ...read, end: drawn === undefined ? end + 1 : 0 };
}

const ZH_JOIN = "(?:[、,和及与或至到~]|-|–|—|以及)";
const ZH_COUNTED = new RegExp(
  `第\\s*${ZH_NUMBER}(?:\\s*[条章节]?\\s*${ZH_JOIN}\\s*第?\\s*${ZH_NUMBER})*\\s*([条章节])`,
  "gu",
);
const ZH_NAMED = new RegExp(
  `(附件|附录|附表|(?<![附代发报列外手仪年图])表)\\s*(?:${ZH_NUMBER}(?:-\\d{1,3})?|[A-Z](?![A-Za-z]))(?:\\s*[、和及与]\\s*(?:附件|附录|附表|表)?\\s*${ZH_NUMBER}(?![\\p{Script=Han}]))*`,
  "gu",
);
const EN_JOIN =
  "(?:\\s*,\\s*(?:and\\s+|or\\s+)?|\\s*&\\s*|\\s+(?:and|or|to|through)\\s+|\\s*[-–—]\\s*)";
const NOT_A_PERIOD = "(?!\\s+(?:days?|weeks?|months?|years?|hours?|per)\\b)";
const EN_NAMED = new RegExp(
  `(?<![\\p{L}\\d])(${EN_WORD})\\s*${EN_NUMBER}(?:${EN_JOIN}(?:(?:${EN_WORD})\\s*)?${EN_NUMBER}${NOT_A_PERIOD})*`,
  "gu",
);

const TEXT_NOUN =
  "agreement|contract|act|law|code|regulations?|directive|policy|standard|treaty|statute|convention|constitution|draft|version|rules|order|report";
const ZH_TEXT_NOUN =
  "法典?|条例|规定|办法|细则|规则|合同|协议书?|章程|制度|准则|公约|指引|解释|方案|报告|文件|标准";
const OWN = /\b(?:this|the present|these)\s+(?:[\p{L}-]+\s+){0,2}$/iu;
const ZH_OWN = new RegExp(
  `[本此](?!公司|人|单位|集团|行|院)[^与和及的之,、]{0,4}(?:${ZH_TEXT_NOUN})(?:的|之|中的?)?\\s*$`,
  "u",
);
const NOUN_BEFORE = new RegExp(
  `\\b(?:${TEXT_NOUN})(?:['’]s)?(?:\\s+(?:of\\s+)?\\d{4})?\\s*,?\\s*$`,
  "iu",
);
const OTHER_BEFORE =
  /(?:['’]s|\b(?:old|former|previous|earlier|original|prior|existing|its|their|his|her|your)|\b(?!AND|OR|TO|OF|IN|THE|UNDER|BY|WITH|SEE|PER)[A-Z]{2,}\s*,?)\s*$/u;
const ZH_OTHER_BEFORE = new RegExp(
  `(?:[》”」]|${ZH_TEXT_NOUN}|原|旧|旧版|上一版)(?:的|之|中的?|里的?|项下)?\\s*,?\\s*$`,
  "u",
);
const OTHER_AFTER = new RegExp(
  `^\\s*,?\\s*(?:of\\s+(?!(?:this|these|the present)\\b)|(?:in|to|from|under)\\s+(?:the|an?|its|their|his|her|that|our|your)\\s+(?:[\\p{L}\\d'’-]+\\s+){0,3}(?:${TEXT_NOUN})\\b)`,
  "iu",
);

/** Whether the words around say the clause is another document's, as in "clause 4 of the framework contract". */
function isAnothers(text: string, from: number, to: number): boolean {
  const before = text.slice(0, from);
  const noun = NOUN_BEFORE.exec(before);
  if (noun ? !OWN.test(before.slice(0, noun.index)) : OTHER_BEFORE.test(before)) return true;
  if (ZH_OTHER_BEFORE.test(before) && !ZH_OWN.test(before)) return true;
  return OTHER_AFTER.test(text.slice(to));
}

const RANGE = /(?:to|through|[-–—~至到])\s*(?:[^\d\s]+\s*)?$/iu;

/** Whose number may have a part after a hyphen, as "表3-1" has. */
const HYPHENATED = new Set(["table", "表", "附表"]);

/** The most clauses of one sentence that are told. */
export const MOST = 5;

const EN_NAMED_HINT = /(?:§|clause|section|article|chapter|annex|appendi|schedule|exhibit|table)/i;

/** The clauses of its own text a sentence names, in its order, each once: "Clauses 4 to 6" is three. */
export function clausesNamedIn(sentence: string): NamedNumber[] {
  if (sentence.length < 2) return [];
  const text = plain(sentence);
  if (!/[A-Za-z§第附表]/.test(text)) return [];
  const named = new Map<string, NamedNumber>();
  const add = (word: string, number: string, chinese: boolean) => {
    const key = `${word} ${number}`;
    if (!named.has(key)) named.set(key, { word, number, chinese });
  };
  const read = (
    match: RegExpMatchArray,
    number: string,
    wordAt: (rest: string) => string | null,
  ) => {
    const [all] = match;
    if (isAnothers(text, match.index ?? 0, (match.index ?? 0) + all.length)) return;
    let word = "";
    let before: number | null = null;
    let last = 0;
    for (const each of all.matchAll(new RegExp(number, "gu"))) {
      const between = all.slice(last, each.index);
      word = wordAt(between) ?? word;
      const chinese = /\p{Script=Han}/u.test(each[0]);
      const [from = "", to] = HYPHENATED.has(word) ? [each[0]] : each[0].split("-");
      for (const [at, part] of (to === undefined ? [from] : [from, to]).entries()) {
        const value = numberOf(word, part);
        const whole = /^\d+$/u.test(value) ? Number(value) : null;
        if (before !== null && whole !== null && (at > 0 || RANGE.test(between)))
          for (let next = before + 1; next < whole && next <= before + MOST; next++)
            add(word, String(next), chinese);
        add(word, value, chinese);
        before = whole;
      }
      last = each.index + each[0].length;
    }
  };
  if (text.includes("第")) {
    for (const match of text.matchAll(ZH_COUNTED)) read(match, ZH_NUMBER, () => match[1] ?? null);
  }
  if (/[附表]/.test(text)) {
    for (const match of text.matchAll(ZH_NAMED))
      read(match, `${ZH_NUMBER}(?:-\\d{1,3})?|[A-Z]`, () => match[1] ?? null);
  }
  if (EN_NAMED_HINT.test(text)) {
    for (const match of text.matchAll(EN_NAMED)) {
      // "the clause I signed"
      if (/^[a-z]+\s+I$/u.test(match[0])) continue;
      read(match, `(?<![\\p{L}\\d.])${EN_NUMBER}`, (between) => {
        const word = new RegExp(EN_WORD, "u").exec(between)?.[0];
        return word === undefined ? null : wordOf(word);
      });
    }
  }
  return [...named.values()];
}

/** The lines the text's own numbering puts at `named`: none where it doesn't say which are meant. */
export function linesAt<Line extends { at: LineNumber }>(
  named: NamedNumber,
  lines: readonly Line[],
): Line[] {
  const here = lines.filter(({ at }) => at.number === named.number);
  const worded = here.filter(({ at }) => at.word === named.word);
  if (worded.length > 0 || !COUNTED.has(named.word)) return worded;
  // Where clauses are written "Article 4", a bare "4." is an item of a list.
  if (
    /^\d+$/u.test(named.number) &&
    lines.some(({ at }) => at.word !== null && COUNTED.has(at.word))
  )
    return [];
  const bare = here.filter(({ at }) => at.word === null);
  const alike = bare.filter(({ at }) => at.chinese === named.chinese);
  return alike.length > 0 ? alike : bare;
}
