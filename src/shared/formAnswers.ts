/**
 * An answer of a word or two under its question, in a form written as lines: "Yes", "24", 不适用.
 * Its words alone say nothing, and the next question's answer may be the same ones. Nor do those
 * beside boxes to tick: "☒ Yes ☐ No".
 */
import { blockTextKey } from "./mindCheck";
import { INLINE_NODE, wordsIn } from "./sentences";

export interface FormLine {
  id: string;
  /** Its words, and each box to tick as the sign it shows. */
  text: string;
  /** A heading, or a cell of a table, each of which is told what it is about another way. */
  apart: boolean;
  /** An item of a numbered list, whose number isn't in its text. */
  numbered?: boolean;
}

/** It ends as a question or a label does, a hint in brackets after it or not: "Expiry date (year):". */
const ASKS = /[?？:：]\s*(?:\([^()]*\)|（[^（）]*）)?$/u;
/** It is numbered as a form's items are: "3. Sum insured", and not as "24.5 million" or 75.0% opens. */
const NUMBERED =
  /^(?:[QＱ]?\d{1,3}(?:\.\d{1,3})*[.、)）:：](?!\d)|[(（]\d{1,3}[)）]|\d{1,3}(?:\.\d{1,3})+\s+(?=\p{Lu}|(?![百千万亿元])\p{Script=Han})|[一二三四五六七八九十]{1,3}、|[(（][一二三四五六七八九十]{1,3}[)）])\s*\S/u;

/** A question or a label with words after it on its line. */
const HOLDS_QUESTION = /[?？:：]\s*\S|^\s*[QＱ(（]?\d{1,3}[.、)）](?!\d)/u;

const MOST_WORDS = 8;
const MOST_CHARACTERS = 16;

/** A box to tick, ticked or not. A ■ or a ✓ alone may be a list's bullet. */
export const hasBox = (line: string): boolean => /[☐☑☒□]/u.test(line);

const SIGNS = /[☐☑☒□■✓✔]/gu;

export const boxesIn = (line: string): number => line.match(SIGNS)?.length ?? 0;

export const withoutBoxes = (line: string): string =>
  line.replace(SIGNS, "").replaceAll(INLINE_NODE, "").replace(/\s+/gu, " ").trim();

/** A line as it is read. */
export const plain = (text: string) => text.replaceAll(INLINE_NODE, "").trim();

export const asks = (line: string): boolean => {
  const words = withoutBoxes(line);
  return ASKS.test(words) || NUMBERED.test(words);
};

/** Whether a line may be an answer that needs its question: a short one that asks nothing itself. */
export function isShortAnswer(line: string): boolean {
  const { words, cjk } = wordsIn(plain(line));
  return words + cjk > 0 && words <= MOST_WORDS && cjk <= MOST_CHARACTERS && !asks(line);
}

/** What the line at `at` answers, where the line before it asks. */
export function askedBefore(lines: readonly FormLine[], at: number): string {
  const line = lines[at];
  if (!line || line.apart || line.numbered || !isShortAnswer(line.text)) return "";
  let before = at - 1;
  const passed = (text = "") => plain(text) === "" || (hasBox(line.text) && hasBox(text));
  while (before >= 0 && passed(lines[before]?.text)) before--;
  const question = lines[before];
  if (!question || question.apart) return "";
  return question.numbered || asks(question.text) ? plain(question.text) : "";
}

/**
 * The key a check keeps beside an answer it found nothing to check in: its Block's words with its
 * question, so it is left out only while both read as they did, and no other line for saying the same.
 */
export const answerKey = (id: string, question: string, text: string): string =>
  blockTextKey(id, question + text);

/** The key of the line at `at`; "" for one that has no question before it or in it, nor a box. */
const keyAt = (lines: readonly FormLine[], at: number): string => {
  const line = lines[at];
  if (!line) return "";
  const question = askedBefore(lines, at);
  const mayAnswer = question !== "" || boxesIn(line.text) > 0 || HOLDS_QUESTION.test(line.text);
  return mayAnswer ? answerKey(line.id, question, line.text) : "";
};

/** A line longer than this is prose, whatever it ends in. */
export const LONGEST_LINE = 400;

/** The key of each line that may be an answer, or hold one after its question. */
export const answerKeysIn = (lines: readonly FormLine[]): string[] =>
  lines.flatMap(({ text, apart }, at) =>
    apart || text.length > LONGEST_LINE ? [] : [keyAt(lines, at)].filter(Boolean),
  );

/** The Blocks of those `keys` that still stand under their question. */
export function standingAnswers(
  lines: () => readonly FormLine[],
  keys: Iterable<string>,
): Set<string> {
  const kept = new Set([...keys].filter((key) => key.includes("=")));
  if (kept.size === 0) return new Set();
  const read = lines();
  return new Set(read.flatMap(({ id }, at) => (kept.has(keyAt(read, at)) ? [id] : [])));
}
