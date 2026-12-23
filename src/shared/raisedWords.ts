/** A sentence's raised and lowered digits: its text holds 10² as "102", as the words 102 (#5040). */

import { comparableCheckSentence } from "./sentences";

const SHIFTED = /[\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u2080-\u2089]/u;

/**
 * `text` with its raised and lowered digits as such, of the same length, where `said`, the same
 * words as the page shows them, has any that `text` writes as plain digits; else undefined.
 */
export function raisedWords(text: string, said: string | undefined): string | undefined {
  if (said === undefined || said === text || said.length !== text.length) return undefined;
  let words = "";
  for (let at = 0; at < text.length; at++) {
    const shown = said.charAt(at);
    words += SHIFTED.test(shown) ? shown : text.charAt(at);
  }
  return words === text ? undefined : words;
}

/** A sentence, or the one a result was asked about: its text, and that with its raised digits. */
export interface AskedWords {
  text: string;
  raised?: string | undefined;
}

/** A sentence's words to compare or keep with a result, from its text and as the page shows it. */
export const askedWith = (text: string, said: string | undefined) => ({
  text,
  raised: raisedWords(text, said),
});

export const askedWords = ({ text, raised }: AskedWords): string => raised ?? text;

/** Whether a result was asked about the sentence's own words: one for 102 says nothing of 10². */
export const sameWords = (a: AskedWords, b: AskedWords): boolean =>
  a.text === b.text && askedWords(a) === askedWords(b);

/** As `sameWords`, but for the spacing a check doesn't read. */
export const comparableWords = (a: AskedWords, b: AskedWords): boolean =>
  comparableCheckSentence(askedWords(a)) === comparableCheckSentence(askedWords(b));

/** The raised words a mark keeps, as its attributes hold them. */
export const readRaisedWords = ({ raised }: Record<string, unknown>): { raised?: string } =>
  typeof raised === "string" ? { raised } : {};
