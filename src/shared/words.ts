/**
 * Multi-script word splitting shared by phrase search (`src/core/agents/phraseMatches.ts`) and the
 * walled-text explanation gate (`src/core/checkRecord/walledTextGate.ts`).
 */

import { normaliseText } from "./text";

/** One word in gap units: CJK particles (`的`, `了`) take half a word in phrase matching. */
export const WORD_UNIT = 2;

/** A word, a number with its separators (84,871 or 79.6), or one Chinese or Japanese character. */
const WORD =
  /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[.,'’](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*/gu;
const HAN_ANY = /\p{Script=Han}/u;
const NON_SPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const CJK_PARTICLES = new Set(["的", "了"]);
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

/**
 * What `normaliseText` may change in text besides folding its white space: anything but printable
 * ASCII and white space, the backtick, which becomes a quote mark, and a hyphen that ends a line.
 */
const RENORMALISED = /[^\t\n\v\f\r\x20-\x5f\x61-\x7e]|-[ \t]*[\n\r\v\f]/;

/**
 * Text as a phrase is matched in it, by the one normaliser quotes are matched by: full-width forms,
 * quote marks and runs of white space folded, case set aside ("O’Brien" reads "o'brien", "２０２５"
 * "2025"). Only matching reads it so: what is shown stays word for word.
 */
export function matchable(text: string): string {
  // Normalising every Passage was most of a phrase search over a large Library (#3970).
  if (!RENORMALISED.test(text)) return text.replace(/\s+/g, " ").trim().toLowerCase();
  return normaliseText(text).toLowerCase();
}

export interface WordToken {
  word: string;
  wordStart: number;
  wordEnd: number;
  startsWord: boolean;
  endsWord: boolean;
  segment: number;
}

export function tokenisePlain(plain: string): WordToken[] {
  if (!NON_SPACED.test(plain)) {
    const matched = plain.match(WORD) ?? [];
    return matched.map((word, index) => ({
      word,
      wordStart: index * WORD_UNIT,
      wordEnd: (index + 1) * WORD_UNIT,
      startsWord: true,
      endsWord: true,
      segment: index,
    }));
  }
  const tokens: WordToken[] = [];
  let units = 0;
  let segIndex = 0;
  for (const part of segmenter.segment(plain)) {
    if (!part.isWordLike) continue;
    const text = part.segment;
    if (HAN_ANY.test(text)) {
      const pieces = text.match(WORD) ?? [];
      if (pieces.length === 0) continue;
      const cost = CJK_PARTICLES.has(text) ? 1 : WORD_UNIT;
      const wordStart = units;
      const wordEnd = units + cost;
      units = wordEnd;
      const segment = segIndex++;
      for (let i = 0; i < pieces.length; i += 1) {
        const word = pieces[i];
        if (word === undefined) continue;
        tokens.push({
          word,
          wordStart,
          wordEnd,
          startsWord: i === 0,
          endsWord: i === pieces.length - 1,
          segment,
        });
      }
      continue;
    }
    const pieces = text.includes("_") ? (text.match(WORD) ?? []) : [text];
    for (const word of pieces) {
      const wordStart = units;
      const wordEnd = units + WORD_UNIT;
      units = wordEnd;
      tokens.push({
        word,
        wordStart,
        wordEnd,
        startsWord: true,
        endsWord: true,
        segment: segIndex++,
      });
    }
  }
  return tokens;
}

export function wordsOf(text: string): string[] {
  return tokenisePlain(matchable(text)).map((token) => token.word);
}

/**
 * Splits already-normalised lowercased text into whole segmented words across every script (Latin
 * with accents, Cyrillic, Korean, Arabic, Japanese kana, Thai, and segmented Han words), matching
 * the word boundaries used by the keyword index (`src/core/documents/keywords.ts`).
 */
export function segmentWords(plain: string): string[] {
  if (!NON_SPACED.test(plain)) return plain.match(WORD) ?? [];
  const words: string[] = [];
  for (const part of segmenter.segment(plain)) {
    if (!part.isWordLike) continue;
    const text = part.segment;
    if (HAN_ANY.test(text)) {
      words.push(text);
    } else if (text.includes("_")) {
      words.push(...(text.match(WORD) ?? []));
    } else {
      words.push(text);
    }
  }
  return words;
}
