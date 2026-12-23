/**
 * A PDF whose fonts don't say which characters they draw: its text reads "S\ue014\ue00f\ue00f" or
 * "6XSSOLHU\u0003WHUPV" where the page shows "Supplier terms". Such a page is read from its picture,
 * and that reading is kept only when it gives clearly more real words than the page's own text.
 */
import { isCjk, normaliseText } from "../../../shared/text";
import type { TextUnit } from "../../../shared/units";

/** Characters no reader can use: private to a font, unassigned, a control, or the mark for a lost one. */
const LOST = /[\p{Co}\p{Cn}\ufffd]|(?![\t\n\r])\p{Cc}/gu;
/** A page with a bullet or a formula in such a font has few of them; one whose fonts are lost, many. */
const LOST_SHARE = 0.1;

const MARKS = /[\p{P}\p{S}]/gu;
/** A number with its sign, separators and percent: its marks say nothing about the page's font. */
const NUMBERS = /[-+−(]*\p{Nd}[\p{Nd}.,:/]*[%‰)]*/gu;
const WORDS = /\p{L}{3,}/gu;
/** A contents page's dots and a form's rule, which are no sign of anything. */
const RUN_OF_ONE = /([\p{P}\p{S}])(?:\s?\1){2,}/gu;
/** Letters read as the marks a font's own numbers stand for, "!\"#\"$\"%": half of them are marks. */
const MARKS_SHARE = 0.4;
/** Such a page has hardly a word left among them; code and data have a word for every few marks. */
const LETTERS_IN_WORDS_A_MARK = 1 / 4;

const SCRIPTS = [
  /\p{sc=Latin}/u,
  /\p{sc=Greek}/u,
  /\p{sc=Cyrillic}/u,
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Bopomofo}]/u,
  /\p{sc=Hangul}/u,
  /\p{sc=Arabic}/u,
  /\p{sc=Hebrew}/u,
  /[\p{sc=Devanagari}\p{sc=Bengali}\p{sc=Tamil}\p{sc=Telugu}\p{sc=Oriya}\p{sc=Malayalam}]/u,
  /[\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\p{sc=Tibetan}]/u,
  /[\p{sc=Ethiopic}\p{sc=Yi}\p{sc=Canadian_Aboriginal}\p{sc=Mongolian}\p{sc=Samaritan}\p{sc=Syriac}]/u,
];
/** A page in letters of this many kinds is no language's: numbers of a font's own taken for letters. */
const MANY_SCRIPTS = 4;

/** Too little text to tell marks and letters of many kinds by. */
const LEAST_TEXT = 20;

/**
 * Whether a page's text is no use: "lost" by characters no reader can use, or "maybe", by marks or
 * letters no language has so many of. Only a first look, which costs nothing: whether the picture
 * says more, `picturesWordsWin` tells, and until it does a "maybe" is a page of text like any other.
 */
export function lossOf(text: string): "lost" | "maybe" | null {
  const solid = text.replace(RUN_OF_ONE, "").replace(/\s+/gu, "");
  const count = (from: string, sign: RegExp) => from.match(sign)?.length ?? 0;
  if (solid.length === 0) return null;
  if (count(solid, LOST) >= solid.length * LOST_SHARE) return "lost";
  const said = text.replace(RUN_OF_ONE, "").replace(NUMBERS, " ");
  const rest = said.replace(/\s+/gu, "");
  if (rest.length < LEAST_TEXT) return null;
  const marks = count(rest, MARKS);
  const inWords = (said.match(WORDS) ?? []).join("").length;
  return (marks >= rest.length * MARKS_SHARE && inWords < marks * LETTERS_IN_WORDS_A_MARK) ||
    SCRIPTS.filter((script) => script.test(rest)).length >= MANY_SCRIPTS
    ? "maybe"
    : null;
}

const WORD = /[\p{L}\p{N}]+/gu;

const wordsIn = (text: string): string[] => normaliseText(text).toLowerCase().match(WORD) ?? [];

/** Fewer words than this on a page's picture say too little of its text. */
const LEAST_WORDS = 3;
/** The model reads Cyrillic or Arabic as Latin letters it is unsure of: that is no text either. */
const SURE_SHARE = 2 / 3;

/**
 * Whether a page's picture gives clearly more real words than its own text: the model is sure of
 * most words it read there, and the text has fewer than half of those.
 */
export function picturesWordsWin(text: string, picture: Pick<TextUnit, "text" | "label">): boolean {
  // Run together: the model often drops the space between two words.
  const own = wordsIn(text).join("");
  const unsure = picture.label?.scan?.unsure ?? [];
  let read = 0;
  let sure = 0;
  let shared = 0;
  for (const { 0: run, index } of picture.text.matchAll(WORD)) {
    const words = isCjk(run) ? [...run] : run.length > 1 ? [run] : [];
    read += words.length;
    if (unsure.some(([from, to]) => from < index + run.length && to > index)) continue;
    sure += words.length;
    shared += words.filter((word) => own.includes(wordsIn(word).join(""))).length;
  }
  return sure >= LEAST_WORDS && sure >= read * SURE_SHARE && shared * 2 < sure;
}
