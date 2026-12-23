import { plainDigits } from "../raisedDigits";

/** A character that starts with a letter or a digit, its marks with it: one of a word's. */
const WORD_START = /^[\p{L}\p{N}]/u;
const HAN_START = /^\p{Script=Han}/u;
/** Two characters a space between parts into two words: of words, neither of them Chinese. */
export const partsWords = (a: string, b: string) =>
  WORD_START.test(a) && WORD_START.test(b) && !HAN_START.test(a) && !HAN_START.test(b);

/** How a text reads to compare it with another: each character, where it starts and where it ends. */
export interface Reading {
  chars: string;
  at: number[];
  ends: number[];
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Words and signs as one reading compares them: any case, and raised digits as plain ones, unless
 * `asWritten`; each character as Unicode composes it, so "résumé" typed either way reads the same;
 * and no spaces but one where a space or a line break parts two letters or digits, as it parts
 * "now here" from "nowhere" (#2589). Beside a Chinese character a space parts nothing, so
 * "使用 Excel" reads as "使用Excel".
 * Each character of the reading keeps where its character starts and ends in the text, in UTF-16 units.
 */
export function readChars(
  characters: Iterable<{ char: string; at: number }>,
  asWritten = false,
): Reading {
  const read: Reading = { chars: "", at: [], ends: [] };
  let last: string | null = null;
  let spaced: number | null = null;
  for (const each of characters) {
    if (/^\s+$/u.test(each.char)) {
      spaced ??= each.at;
      continue;
    }
    if (last !== null && spaced !== null && partsWords(last, each.char)) {
      read.chars += " ";
      read.at.push(spaced);
      read.ends.push(spaced + 1);
    }
    spaced = null;
    const char = asWritten
      ? each.char.normalize("NFC")
      : plainDigits(each.char.toLowerCase().normalize("NFC"));
    read.chars += char;
    for (let unit = 0; unit < char.length; unit++) {
      read.at.push(each.at);
      read.ends.push(each.at + each.char.length);
    }
    last = each.char;
  }
  return read;
}

/** Each character of a text as one sees it, with where it starts: positions in a Block count UTF-16 units. */
export const graphemesOf = (text: string, from: number) =>
  [...GRAPHEMES.segment(text)].map(({ segment, index }) => ({ char: segment, at: from + index }));
