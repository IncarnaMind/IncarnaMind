/**
 * Searching for the words a User types, in text indexed as Passages are
 * (./documents/keywords): normalised, traditional Chinese read as simplified,
 * split into words with `Intl.Segmenter`. A search looks for every word of
 * the query, the last letters of each still to type; this finds the same
 * words again in a piece of text, to mark them in a short excerpt.
 * Conversations, the words inside Minds and ⌘K's words in Documents share it.
 */
import { foldSegment } from "../shared/findFold";
import { SIMPLIFIED } from "../shared/hanVariants";
import {
  type NormalisedUnit,
  normaliseText,
  normaliseWithOffsets,
  withoutLineSoftHyphen,
} from "../shared/text";
import type { TextRange } from "./api";
import { keywordTerms, keywordText, otherForm, withoutCommas } from "./documents/keywords";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

/** How much of a text an excerpt shows before the first word found, and in all, in characters. */
const EXCERPT_BEFORE = 40;
const EXCERPT_LENGTH = 160;

/** Accents off, as the index's tokenizer takes them off (`remove_diacritics 2`). */
const withoutAccents = (word: string) =>
  word
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .normalize("NFC");

const HAN = /[\u3400-\u9fff]/g;
const simplified = (text: string) => text.replace(HAN, (char) => SIMPLIFIED.get(char) ?? char);

/** A hyphenated word of non-CJK letters (e.g. "self-reported", "éco-friendly") in normalised query text. */
const HYPHEN_WORD = /(?<![\p{L}\p{N}])\p{L}+(?:-\p{L}+)+(?![\p{L}\p{N}])/gu;
const SINGLE_HYPHEN_WORD = /^\p{L}+(?:-\p{L}+)+$/u;
const SINGLE_HAN = /^[\u3400-\u9fff]$/;
const LATIN_WORD = /^\p{L}+$/u;

/** Terms explicitly built from a hyphenated word (not an ordinary multi-word phrase like "no table"). */
const hyphenTerms = new WeakSet<readonly string[]>();
const isHyphenTerm = (term: readonly string[]) => hyphenTerms.has(term);

const markHyphen = (parts: string[]): string[] => {
  if (parts.length >= 2 && parts.every((word) => LATIN_WORD.test(word) && !SINGLE_HAN.test(word))) {
    hyphenTerms.add(parts);
  }
  return parts;
};

/** The words a search looks for (see `keywordTerms`), each as its tokens, accents off. */
export function searchTerms(query: string, alsoLeftOut?: ReadonlySet<string>): string[][] {
  const normalised = normaliseText(query);
  const hyphenParts = new Map<string, string[]>();
  const withoutHyphens = normalised.replace(HYPHEN_WORD, (word) => {
    const parts = word
      .split("-")
      .map((part) => withoutAccents(part.toLowerCase()))
      .filter(Boolean);
    if (
      parts.length >= 2 &&
      parts.every((part) => LATIN_WORD.test(part) && !SINGLE_HAN.test(part))
    ) {
      hyphenParts.set(parts.join(" "), markHyphen(parts));
      return " ";
    }
    return word;
  });
  const base = keywordTerms(withoutHyphens, alsoLeftOut).map((term) =>
    term.split(" ").map(withoutAccents),
  );
  if (hyphenParts.size === 0) return base;
  return [...hyphenParts.values(), ...base];
}

/** A number of four digits or more, with commas in threes or without. */
const NUMBER = /^(?:\d{1,3}(?:,\d{3})+|\d{4,})(?:\.\d+)?$/;

export { otherForm };

/** Whether `word` begins `seen`; 41,250 isn't the beginning of the number 41,250,000. */
const begins = (seen: string, word: string) =>
  seen.startsWith(word) && !(seen.charAt(word.length) === "," && NUMBER.test(word));

/** Whether `seen` is the number `word` is, written either way, its decimals still to type. */
function sameNumber(seen: string, word: string): boolean {
  const there = withoutCommas(seen);
  const asked = withoutCommas(word);
  return there !== null && asked !== null && (there === asked || there.startsWith(`${asked}.`));
}

const quoted = (words: string) => `"${words.replaceAll('"', '""')}"`;

/**
 * The FTS5 query for one term: its tokens as a phrase, the last one a prefix, so "cool" finds
 * "cooling" while the User types; a number is found written the other way too, and a hyphenated
 * word ("self-reported") matches both "self reported" and its line-break join "selfreported".
 */
export function termQuery(term: readonly string[]): string {
  const typed = `${quoted(term.join(" "))} *`;
  if (isHyphenTerm(term)) return `(${typed} OR ${quoted(term.join(""))} *)`;
  const other = term.length === 1 ? otherForm(term[0] ?? "") : null;
  return other === null ? typed : `(${typed} OR ${quoted(other)})`;
}

/** The query's words as they were typed, one after another; null for a single word, which `searchTerms` finds. */
export function phraseTerm(query: string): string[] | null {
  const normalised = normaliseText(query).trim();
  const words = keywordText(query).split(" ").filter(Boolean).map(withoutAccents);
  if (words.length <= 1) return null;
  return SINGLE_HYPHEN_WORD.test(normalised) ? markHyphen(words) : words;
}

interface Token {
  word: string;
  start: number;
  end: number;
}

/**
 * The words of `units` (from `normaliseWithOffsets`), each with the UTF-16 span of the original
 * text it came from. `keepOptional` keeps line-end hyphens ("self-reported" as two words), while
 * false skips them ("inter-national" and "self-reported" as one word), so both ways of joining
 * across a line break match and highlight the raw text.
 */
function tokensFromUnits(units: readonly NormalisedUnit[], keepOptional: boolean): Token[] {
  const live = units.filter((unit) =>
    keepOptional ? !unit.removed || unit.optional : !unit.removed && !unit.optional,
  );
  if (live.length === 0) return [];
  const norm = simplified(live.map((unit) => unit.char).join(""));
  const tokens: Token[] = [];
  for (const segment of segmenter.segment(norm)) {
    if (!segment.isWordLike) continue;
    const first = live[segment.index];
    const last = live[segment.index + segment.segment.length - 1];
    if (!first || !last) continue;
    const word = foldSegment(segment.segment);
    if (word) tokens.push({ word, start: first.start, end: last.end });
  }
  return tokens;
}

function scanTokens(
  tokens: readonly Token[],
  terms: readonly (readonly string[])[],
  within: number,
  found: TextRange[],
): void {
  let first = Number.POSITIVE_INFINITY;
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at] as Token;
    if (token.start > first + within) break;
    for (const term of terms) {
      if (isHyphenTerm(term) && begins(token.word, term.join(""))) {
        found.push({ start: token.start, end: token.end });
        first = Math.min(first, token.start);
        continue;
      }
      const from = at - (term.length - 1);
      const matches =
        from >= 0 &&
        term.every((word, index) => {
          const seen = tokens[from + index]?.word ?? "";
          if (index < term.length - 1) {
            if (seen === word) return true;
            const plain = withoutCommas(seen);
            return plain !== null && plain === (withoutCommas(word) ?? word);
          }
          return begins(seen, word) || sameNumber(seen, word);
        });
      const start = tokens[from]?.start;
      if (!matches || start === undefined) continue;
      found.push({ start, end: token.end });
      first = Math.min(first, start);
    }
  }
}

/**
 * Where the terms are in `text`, in order, overlapping ones joined. With `within`, only those
 * that end at most that many characters after the first one found starts. Runs over the shared
 * normalised-to-raw offset map (`normaliseWithOffsets`), so hyphenated line breaks and spaced CJK
 * match and highlight their exact spans in `text`.
 */
export function findTerms(
  text: string,
  terms: readonly (readonly string[])[],
  within = Number.POSITIVE_INFINITY,
): TextRange[] {
  if (terms.length === 0) return [];
  const { units } = normaliseWithOffsets(withoutLineSoftHyphen(text));
  const found: TextRange[] = [];
  scanTokens(tokensFromUnits(units, false), terms, within, found);
  if (units.some((unit) => unit.optional)) {
    scanTokens(tokensFromUnits(units, true), terms, within, found);
  }
  found.sort((a, b) => a.start - b.start || a.end - b.end);
  const joined: TextRange[] = [];
  for (const range of found) {
    const previous = joined.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else joined.push({ ...range });
  }
  return joined;
}

/**
 * Whether the text holds each number among the terms: the index reads 41,250 as two words, which
 * 41,250,000 and "41 250" hold as well.
 */
export const holdsNumbers = (text: string, terms: readonly (readonly string[])[]): boolean =>
  terms
    .filter((term) => term.length === 1 && otherForm(term[0] ?? "") !== null)
    .every((term) => findTerms(text, [term]).length > 0);

/** Moves an offset off the second half of a surrogate pair, so no character is cut. */
function wholeCharacter(text: string, at: number): number {
  const code = text.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff ? at - 1 : at;
}

/**
 * A short excerpt of plain text around the first word found, with "…" where it
 * is cut, and where the words found are in the excerpt: a phrase longer than it as far as it shows.
 */
export function excerptOf(
  text: string,
  terms: readonly (readonly string[])[],
): { excerpt: string; highlights: TextRange[] } {
  const ranges = findTerms(text, terms, EXCERPT_LENGTH);
  const first = ranges[0]?.start ?? 0;
  let start = first <= EXCERPT_BEFORE ? 0 : wholeCharacter(text, first - EXCERPT_BEFORE);
  // Not in the middle of a word, where words are split by spaces.
  const space = start > 0 ? text.slice(start, first).search(/\s/) : -1;
  if (space !== -1) start += space + 1;
  const end =
    start + EXCERPT_LENGTH >= text.length
      ? text.length
      : wholeCharacter(text, start + EXCERPT_LENGTH);
  const before = start > 0 ? "…" : "";
  const excerpt = `${before}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
  const shift = before.length - start;
  const highlights = ranges
    .filter(
      (range) =>
        range.start >= start && (range.end <= end || range.end - range.start > EXCERPT_LENGTH / 2),
    )
    .map((range) => ({ start: range.start + shift, end: Math.min(range.end, end) + shift }));
  return { excerpt, highlights };
}
