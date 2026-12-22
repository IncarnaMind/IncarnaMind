import { INLINE_NODE, sentenceSpans } from "./sentences";

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
/** What holds a digit and is no figure: a date, a year, a page, a caption's or an item's number, a version, a code. */
const NOT_FIGURES = new RegExp(
  [
    "\\d{1,4}[-/.]\\d{1,2}[-/.]\\d{1,4}",
    `\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+\\d{4})?`,
    `${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?`,
    "\\d{4}\\s*年(?:\\s*\\d{1,2}\\s*月)?(?:\\s*\\d{1,2}\\s*日)?",
    "\\d{1,2}\\s*月(?:\\s*\\d{1,2}\\s*日)?",
    "(?:page|table|figure|fig\\.|version|v|no\\.|q)\\s*\\d+(?:\\.\\d+)*(?:\\s+of\\s+\\d+)?",
    "[第表图圖]\\s*\\d+(?:[-.]\\d+)*(?:\\s*[页頁章节節条條])?",
    "^\\s*\\(?\\d+(?:\\.\\d+)*[.)、）]\\s+",
    "(?<![\\p{Script=Latin}_])[\\p{Script=Latin}_]+[-_]?\\d+[\\p{Script=Latin}\\d]*",
    "(?<![\\d.,])(?:19|20)\\d{2}(?![\\d.,%])",
  ].join("|"),
  "giu",
);
export const ENDS_A_SENTENCE = /[.!?。！？؟।…]["'”’»)\]」』）]*$/u;
/** Letters and digits enough to say something: "Approx." and "是。" say nothing alone. */
const LEAST_WORDS = 3;
const LEAST_CHARACTERS = 6;
const SOURCE =
  /https?:|\bdoi\b|\bibid\b|\bpp?\.\s?\d|\(\d{4}[a-z]?\)|\[[A-Z](?:\/OL)?\]|\.(?:pdf|docx?|pptx?|xlsx?)\b|^\s*(?:sources?|(?:资料|数据)?来源)\s*[:：]/i;

const saysSentence = (line: string): boolean =>
  ENDS_A_SENTENCE.test(line) &&
  (line.split(/\s+/).length >= LEAST_WORDS ||
    (line.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu)
      ?.length ?? 0) >= LEAST_CHARACTERS);

const saysFigure = (line: string): boolean => /\d/.test(line.replace(NOT_FIGURES, " "));

/** The first line, or cell of a row, with a sentence or a figure in it; null for none. */
export function saidIn(text: string): string | null {
  const lines = text
    .replaceAll(INLINE_NODE, " ")
    .split(/[\n\t]/)
    .map((line) => line.trim());
  return lines.find((line) => saysSentence(line) || saysFigure(line)) ?? null;
}

/**
 * A footnote's sentences before the first that names a source: from there on it says where words
 * come from, which the check of the sentence it stands on looks for itself.
 */
export function beforeSource(text: string): { from: number; to: number }[] {
  const spans = sentenceSpans(text);
  const at = spans.findIndex(({ from, to }) => SOURCE.test(text.slice(from, to)));
  return at < 0 ? spans : spans.slice(0, at);
}

/** `saidIn` of a footnote's text. */
export const saidInNote = (text: string): string | null =>
  saidIn(text.slice(0, beforeSource(text).at(-1)?.to ?? 0));
