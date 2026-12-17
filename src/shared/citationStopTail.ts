import { INLINE_NODE } from "./sentences";

const CLOSING = /[\s.!?。！？…;；:："'”’)）\]】」』]+$/u;
const TAIL = new RegExp(
  `[\\s${INLINE_NODE}]*${INLINE_NODE}[\\s${INLINE_NODE}"'”’)）\\]】」』]*$`,
  "u",
);
export const SENTENCE_STOP = /[.!?。！？…]/u;
export const LIST_NUMBER_STOP = /^\s*\d+\.$/u;

export const citationClosingLength = (words: string): number =>
  CLOSING.exec(words)?.[0].length ?? 0;

export function stopOf(words: string): { stop: number; after: number } | null {
  const tail = TAIL.exec(words)?.[0] ?? "";
  if (!tail.includes(INLINE_NODE)) return null;
  const head = words.slice(0, words.length - tail.length);
  if (LIST_NUMBER_STOP.test(head)) return null;
  const closing = citationClosingLength(head);
  if (!SENTENCE_STOP.test(head.slice(head.length - closing))) return null;
  return { stop: head.length - closing, after: head.length };
}
