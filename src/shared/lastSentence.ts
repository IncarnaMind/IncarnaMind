import { INLINE_NODE, sentenceSpans, wordsAt } from "./sentences";

/** The longest sentence Cite… starts with: a paragraph without a full stop gives its last words. */
const LONGEST_START = 400;

/**
 * The sentence being written (#281): the last of the text before the caret,
 * which may not have its full stop yet; empty when nothing is written. Inline
 * nodes are left out, as the words around them are what is searched.
 */
export function lastSentence(text: string): string {
  const spans = sentenceSpans(text);
  const last = spans.at(-1);
  if (!last) return "";
  const sentence = wordsAt(text, last).replaceAll(INLINE_NODE, "").trim();
  if (sentence.length <= LONGEST_START) return sentence;
  const tail = sentence.slice(-LONGEST_START);
  const word = tail.search(/\s/u);
  return word === -1 ? tail : tail.slice(word + 1).trim();
}
