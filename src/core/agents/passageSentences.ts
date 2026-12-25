/** The sentences of a Passage, which its Citation handles number and a search tells its place by. */
import { listNumberSpans, onlyListNumber } from "../../shared/listNumbers";
import { errorValuesAsWords } from "../../shared/sentenceStops";
import { printedWrapsAsSpaces } from "../answers/wholeSentences";
import type { DocumentKind } from "../api";

const MAX_SENTENCE_CHARS = 1_000;
const MIDDLE_INITIAL =
  /(?!(?:Appendix|Section|Part|Chapter|Table|Figure|Exhibit)\b)(\p{Lu}\p{Ll}+(?: +| *\r?\n *)\p{Lu})\.(?=(?: +| *\r?\n *)\p{Lu}\p{Ll}+[.,;])/gu;
const HAS_WORD_CHAR = /\p{L}|\p{N}/u;
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

export interface PassageSentenceSpan {
  /** 1-based sentence index within the full Passage text. */
  index: number;
  start: number;
  end: number;
  text: string;
}

/**
 * Splits `fullText` into trimmed non-empty sentence spans with exact character
 * offsets. Shared between sentence Citation indexing and `sentencesOf` in `access.ts`.
 */
export function sentenceSpansOf(
  fullText: string,
  options?: { maxChars?: number; requireWord?: boolean; documentKind?: DocumentKind },
): PassageSentenceSpan[] {
  const maxChars = options?.maxChars ?? Number.POSITIVE_INFINITY;
  const requireWord = options?.requireWord ?? false;
  const spans: PassageSentenceSpan[] = [];
  const kind = options?.documentKind;
  const printed = kind === "pdf" || kind === "text";
  const flow = printed
    ? printedWrapsAsSpaces(fullText.replace(MIDDLE_INITIAL, "$1 "))
    : errorValuesAsWords(fullText);
  /** Where a clause's number starts that the line's next sentence is read with: "13. The Buyer …" (#5125). */
  let numberAt: number | null = null;
  const add = (part: string, at: number) => {
    const words = part.trim();
    if (!words || words.length > maxChars || (requireWord && !HAS_WORD_CHAR.test(words))) return;
    const own = at + part.length - part.trimStart().length;
    if (HAS_WORD_CHAR.test(words) && onlyListNumber(words)) {
      numberAt ??= own;
      return;
    }
    const start = numberAt ?? own;
    numberAt = null;
    const end = own + words.length;
    spans.push({ index: spans.length + 1, start, end, text: fullText.slice(start, end) });
  };
  let lineStart = 0;
  for (const line of flow.split("\n")) {
    numberAt = null;
    // A clause is cited by its words, which hold once it has another number (#5023).
    const words = listNumberSpans(line)[0]?.end ?? 0;
    for (const { segment, index } of sentenceSegmenter.segment(line.slice(words))) {
      const at = lineStart + words + index;
      const original = fullText.slice(at, at + segment.length);
      // Keep lines addressable in overlong sentences and plain text records without sentence stops.
      if (
        original.includes("\n") &&
        (original.trim().length > MAX_SENTENCE_CHARS ||
          (kind === "text" && !/[.!?;。！？；](?:\s|$)/u.test(original)))
      ) {
        for (const part of sentenceSegmenter.segment(original)) add(part.segment, at + part.index);
      } else add(original, at);
    }
    lineStart += line.length + 1;
  }
  return spans;
}

/** The sentences of a Passage that get a handle, numbered as its handles number them. */
export function citeSpansOf(fullText: string, documentKind?: DocumentKind): PassageSentenceSpan[] {
  return sentenceSpansOf(fullText, {
    maxChars: MAX_SENTENCE_CHARS,
    requireWord: true,
    documentKind,
  });
}
