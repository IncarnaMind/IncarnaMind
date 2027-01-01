import { readFigures } from "./figures";
import { figuresOf, NUMBER_WORD } from "./numberWords";

const CAPITALS = /[壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]/u;
const CURRENCY = /^(?:pounds?|dollars?|euros?|yuan|renminbi|francs?|rupees?)$/u;
const PARTS = /^(?:pence|penny|cents?)$/u;
const NUMBER = new RegExp(`^(?:${NUMBER_WORD})$`, "u");
/** What may stand right before the number: anything else, "about" or "half", leaves it unsure. */
const LEADS_IN = /[:：]$|^(?:words|say|is|of|to|only|eur|gbp|usd|cny|rmb)$/u;
const COUNTRY = /^(?:us|uk|australian|canadian|swiss|chinese)$/u;

/** The number that the words before `end` say, where they say one alone, and where it starts. */
function numberBefore(
  words: readonly string[],
  end: number,
): { value: number; from: number } | null {
  let from = end;
  while (NUMBER.test(words[from - 1] ?? "") || (words[from - 1] === "and" && from < end)) from--;
  if (words[from] === "and") from++;
  const [only, ...others] = figuresOf(words.slice(from, end).filter((word) => word !== "and"));
  return only && others.length === 0 ? { value: only.value, from } : null;
}

/** "Thirteen thousand, six hundred and eleven pounds and sixty pence", on a line that says it is in words. */
function saidInEnglish(text: string): number | null {
  if (!/\b(?:words|only)\b/iu.test(text)) return null;
  const words = text
    .toLowerCase()
    .replace(/(?<=[a-z])(?:-(?=[a-z])|[,.;)](?=\s|$))/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
  const [at, ...more] = words.flatMap((word, index) => (CURRENCY.test(word) ? [index] : []));
  if (at === undefined || more.length > 0) return null;
  const whole = numberBefore(words, COUNTRY.test(words[at - 1] ?? "") ? at - 1 : at);
  if (!whole || (whole.from > 0 && !LEADS_IN.test(words[whole.from - 1] ?? ""))) return null;
  const rest = words.slice(at + 1).filter((word) => word !== "sterling" && word !== "only");
  if (rest.length === 0) return whole.value;
  const part = PARTS.test(rest.at(-1) ?? "") ? numberBefore(rest, rest.length - 1) : null;
  const joined = part?.from === 0 || (part?.from === 1 && rest[0] === "and");
  return part && joined && part.value < 100 ? whole.value + part.value / 100 : null;
}

/**
 * The amount a line writes out in words, as an invoice's total is ("壹万贰仟元整", "Two hundred
 * pounds only"); null for any other line, and for words that can't be read for sure.
 */
export function amountInWords(text: string): number | null {
  if (!CAPITALS.test(text)) return saidInEnglish(text);
  const written = readFigures(text).filter(({ chars }) => CAPITALS.test(chars));
  const [only] = written;
  if (!only || written.length > 1 || only.unit.kind !== "currency" || only.approximate) return null;
  const rest = `${text.slice(0, only.start)}|${text.slice(only.end)}`;
  return CAPITALS.test(rest) || only.rangeTo !== null || only.ambiguous.length > 0
    ? null
    : only.value;
}
