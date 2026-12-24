/**
 * Lines broken by hand at a column inside a paragraph, as many Markdown files have them: such a
 * break is a space, or nothing between two Chinese characters, and ends no sentence (#5021). In
 * doubt a break stays one: two lines read as one hide a sentence.
 */

import { isSpaceless } from "./text";

const INLINE_NODES = /\uFFFC/gu;

/** A character as wide as two Latin letters: CJK, and full-width marks. */
export const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF]/u;

/** How wide a line is, in Latin letters. */
export const widthOf = (line: string): number =>
  [...line].reduce((width, char) => width + (WIDE.test(char) ? 2 : 1), 0);

/** A line that stops mid-sentence, at a comma or a little word no heading ends with: the next goes on with it. */
export const MID_SENTENCE =
  /(?:[,，、]|\b(?:a|an|the|of|to|in|on|at|by|for|with|and|or|from|as|than|that|is|are|was|were|be|per))$/iu;

const LIST_ITEM =
  /^(?:[-*+•●▪·–—]\s|[•●▪]|\d{1,3}(?:[.)]\s|[.)）、](?=\p{Script=Han}))|[（(][\p{L}\p{N}]{1,3}[)）]\s|[①-⑳]|\[[^\]]+\]:)/u;
/** "Name: value", but not "on the patch type:" or "贾母笑道：“…", which go on. */
const NAMED_VALUE =
  /^(?:[\p{Lu}\p{N}][\p{L}\p{N}_ .-]{0,30}:(?:\s|$)|[\p{L}\p{N} ]{1,10}：(?!["“「『]))/u;

const startsAnItem = (line: string): boolean => LIST_ITEM.test(line) || NAMED_VALUE.test(line);

/** An item's next line, set in under its words; not a setting of its own ("  run: build"). */
const SET_IN = /^\s+(?![\w.-]+:)[\p{Ll}\p{Script=Han}]/u;

/** Whether `next`, with the space it starts with, is one more line of the list item `item`. */
export const goesOnInItem = (item: string, next: string): boolean =>
  SET_IN.test(next) && !NAMED_VALUE.test(next.trimStart()) && LIST_ITEM.test(item.trimStart());

const COLUMNS_APART = /\S(?:\s{3,}|\s*[\t|｜]\s*)\S/u;
/** Two spaces set columns apart too, but not after a stop. */
const TWO_SPACES_APART = /[^\s.!?:;"”)\]]\s{2}\S/u;
const FIGURE = /^[(（]?[-+−–]?\p{Sc}?\(?[-+−]?\d[\d.,%]*\)?[%‰]?$/u;
const ENDS_IN_FIGURES = 2;

/** Whether a line is a row of a table typed as text: columns set apart, or mostly figures. */
function isRow(line: string): boolean {
  if (COLUMNS_APART.test(line) || TWO_SPACES_APART.test(line)) return true;
  const words = line.split(/\s+/u);
  const figures = words.map((word) => FIGURE.test(word) && !word.endsWith(","));
  if (figures.filter(Boolean).length * 2 > words.length) return true;
  return words.length > ENDS_IN_FIGURES && figures.slice(-ENDS_IN_FIGURES).every(Boolean);
}

/** Whether a line ends a sentence, or names what follows. */
export const ENDS = /[.!?。！？…:：;；][*_"”’'）)\]】」』]*$/u;
const NOTE_MARKS = /[¹²³⁰⁴-⁹①-⑳]+$/u;
const ONLY_A_LINK = /^(?:https?:\/\/|www\.)\S+$/iu;
const STARTS_WITH_A_TAG = /^<\/?[a-z!]/iu;
const GOES_ON = /^[\p{Ll}(,\p{Script=Han}]/u;

/**
 * Whether a Chinese line holds a sentence's end and stops inside the next one, which ends in
 * `next`: no title or address does, however narrow its lines (#5028).
 */
export const stopsInSentence = (line: string, next: string): boolean =>
  /[。！？][^。！？]*[\p{Script=Han}\p{N}]$/u.test(line) &&
  /^[\p{Script=Han}\p{N}].*[。！？]/u.test(next);

/** The narrowest paragraph read as wrapped at a column. */
const WRAPPED_WIDTH = 60;
/** How much of a paragraph's width a line and the next word fill, for the word not to have fitted. */
const FULL_LINE = 0.8;

/** The first word of a line, which a line wrapped before it had no room for. */
const firstWord = (line: string): string => {
  const [first = ""] = line;
  return WIDE.test(first) ? first : (/^\S+/u.exec(line)?.[0].split(WIDE)[0] ?? "");
};

/** Whether `line` had no room for the first word of `next`, in lines as wide as `width`. */
const isFullLine = (line: string, next: string, width: number): boolean =>
  widthOf(line) + 1 + widthOf(firstWord(next)) >= width * FULL_LINE;

const standsAlone = (line: string) =>
  line === "" || ONLY_A_LINK.test(line) || STARTS_WITH_A_TAG.test(line) || isRow(line);

/** Whether `next` goes on with `line`, which a paragraph or a file wrapped at `width` columns broke. */
export function goesOnIn(line: string, next: string, width: number): boolean {
  if (standsAlone(line) || standsAlone(next) || startsAnItem(next)) return false;
  if (ENDS.test(line.replace(NOTE_MARKS, ""))) return false;
  if (width >= WRAPPED_WIDTH && isFullLine(line, next, width)) return true;
  if (stopsInSentence(line, next)) return true;
  return MID_SENTENCE.test(line) && GOES_ON.test(next);
}

/** Where the line breaks of a paragraph's text are that only wrap its line. */
function wrapsIn(text: string): number[] {
  if (!text.includes("\n")) return [];
  // A Citation's marker takes no room in the file the line was wrapped in, or is counted in none.
  const lines = text.split("\n").map((line) => line.replace(INLINE_NODES, "").trim());
  const width = Math.max(...lines.map(widthOf));
  const found: number[] = [];
  let at = -1;
  for (const [index, line] of lines.slice(0, -1).entries()) {
    at = text.indexOf("\n", at + 1);
    if (goesOnIn(line, lines[index + 1] ?? "", width)) found.push(at);
  }
  return found;
}

/** A paragraph's text with a space for each break that only wraps its line, every place as it was. */
export function wrapsAsSpaces(text: string): string {
  const wraps = wrapsIn(text);
  if (wraps.length === 0) return text;
  const starts = [0, ...wraps.map((at) => at + 1)];
  return starts.map((start, index) => text.slice(start, wraps[index])).join(" ");
}

const BREAK = /[^\S\n]*\n[^\S\n]*/gu;

/** A break of a sentence whose stop ends nothing ("Mr.\nSmith") was read as one before #5021, and stays. */
const isKept = (before: string) => before.endsWith(".");

/** What a check reads for each break inside a sentence: where it is, and a space or nothing. */
export function breaksRead(sentence: string): { from: number; to: number; read: "" | " " }[] {
  return [...sentence.matchAll(BREAK)].flatMap((found) => {
    const from = found.index;
    const to = from + found[0].length;
    const before = sentence.slice(0, from).replace(INLINE_NODES, "");
    if (isKept(before)) return [];
    const [last = ""] = before.slice(-1);
    const [first = ""] = sentence.slice(to).replace(INLINE_NODES, "");
    return [{ from, to, read: isSpaceless(last) && isSpaceless(first) ? "" : " " }];
  });
}

/** A sentence's words on one line: every break left in one only wraps its line. */
export function onOneLine(sentence: string): string {
  if (!sentence.includes("\n")) return sentence;
  let read = "";
  let at = 0;
  for (const each of breaksRead(sentence)) {
    read += sentence.slice(at, each.from) + each.read;
    at = each.to;
  }
  return read + sentence.slice(at);
}

/** A paragraph's words, those of each wrapped line on one. */
export function wrapsRead(paragraph: string): string {
  const wraps = new Set(wrapsIn(paragraph));
  if (wraps.size === 0) return paragraph;
  let start = 0;
  let read = "";
  for (let at = paragraph.indexOf("\n"); at >= 0; at = paragraph.indexOf("\n", at + 1)) {
    if (wraps.has(at)) continue;
    read += `${onOneLine(paragraph.slice(start, at))}\n`;
    start = at + 1;
  }
  return read + onOneLine(paragraph.slice(start));
}
