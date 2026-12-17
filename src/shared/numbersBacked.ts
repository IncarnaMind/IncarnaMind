import { type Figure, readFigures } from "./figures";
import { figuresOf, INTEGER_WORDS } from "./numberWords";
import { normaliseText } from "./text";

/** A number as written in digits, with the points and commas between them, a sign before it and a percent after it. */
const NUMBER = /([-−]?)(\d+(?:[.,]\d+)*)(\s?(?:%|percent\b|per cent\b))?/giu;
/** What a "-" right after it joins to a number instead of signing it: "10-12", "COVID-19"; a Chinese character doesn't. */
const JOINED = /(?!\p{Script=Han})[\p{L}\p{N}]/u;
/** English number words in a row, and a decimal point or percent said after them. */
const WORD_NUMBER = new RegExp(
  `\\b(${INTEGER_WORDS})\\b(\\s+point\\b)?(\\s+(?:percent|per cent)\\b)?`,
  "giu",
);
const DIGIT = /\d/;

/**
 * The numbers written in digits in a text, compared without thousands separators ("1,240,000" is
 * 1240000), with their sign and percent: "-5" isn't "5", nor is "20%" "20".
 */
export const writtenDigits = (text: string): string[] => {
  const normal = normaliseText(text);
  return [...normal.matchAll(NUMBER)].map((match) => {
    const signed = match[1] !== "" && !JOINED.test(normal[match.index - 1] ?? "");
    const digits = (match[2] ?? "").replace(/,(?=\d{3}(?!\d))/g, "");
    return `${signed ? "-" : ""}${digits}${match[3] ? "%" : ""}`;
  });
};

interface Said {
  value: number;
  percent: boolean;
}

const saidOf = (figure: Figure): Said => ({
  value: figure.value,
  percent: figure.unit.kind === "percent",
});

/** Every figure `readFigures` reads in `text`, or null when it can't read them. */
function figuresIn(text: string): Figure[] | null {
  try {
    return readFigures(text);
  } catch (error) {
    console.error(error);
    return null;
  }
}

/**
 * The numbers `text` writes without digits, in English words or in Chinese numerals, by value;
 * null when one of them can't be read for certain ("two point four", a numeral read two ways).
 * A lone "one" to "nine" is taken for a word, as it mostly is.
 */
function numbersInWords(text: string): Said[] | null {
  const normal = normaliseText(text);
  const out: Said[] = [];
  for (const match of normal.matchAll(WORD_NUMBER)) {
    if (match[2]) return null;
    const words = (match[1] ?? "")
      .toLowerCase()
      .split(/[\s-]+/)
      .filter((word) => word !== "and");
    for (const figure of figuresOf(words)) {
      if (figure.small && !match[3]) continue;
      out.push({ value: match[3] ? figure.value / 100 : figure.value, percent: Boolean(match[3]) });
    }
  }
  const figures = figuresIn(normal);
  if (figures === null) return null;
  for (const figure of figures) {
    if (DIGIT.test(figure.chars)) continue;
    if (figure.ambiguous.length > 0) return null;
    out.push(saidOf(figure));
  }
  return out;
}

/** Every number `text` gives, as a value: in digits, in words or in Chinese numerals. */
function numbersIn(text: string): Said[] {
  return [...(figuresIn(normaliseText(text)) ?? []).map(saidOf), ...(numbersInWords(text) ?? [])];
}

const same = (a: Said, b: Said) =>
  a.percent === b.percent && Math.abs(a.value - b.value) <= 1e-9 * Math.max(1, Math.abs(a.value));

/**
 * Whether every number in `text` is in one of `backing`. A number in digits must be written there
 * as it is, sign and percent too: a number in another unit or scale isn't taken for it. A number
 * in words or Chinese numerals must be one there by value, and one that can't be read for certain
 * is never backed.
 */
export function numbersBacked(text: string, ...backing: readonly string[]): boolean {
  const backed = new Set(backing.flatMap(writtenDigits));
  if (!writtenDigits(text).every((number) => backed.has(number))) return false;
  const inWords = numbersInWords(text);
  if (inWords === null) return false;
  if (inWords.length === 0) return true;
  const given = backing.flatMap(numbersIn);
  return inWords.every((number) => given.some((each) => same(each, number)));
}
