import { keywordText } from "./keywords";
import { repeatedStart } from "./passages";

/** The text a stored Passage adds past what it repeats of the Passage before it (#3989). */
export function ownTextAfter(previous: string | undefined, text: string): string {
  if (previous === undefined) return text;
  return text.slice(repeatedStart(previous, text)).trimStart();
}

/** The words of what a Passage adds past its overlap, given the words of the whole of it. */
export function ownKeywordText(
  previous: string | undefined,
  text: string,
  keywords: string,
): string {
  const own = ownTextAfter(previous, text);
  return own === text ? keywords : keywordText(own);
}

/** Each Passage of one Document, in order, with the words of its whole text and of its own part. */
export function withOwnKeywords<T extends { text: string }>(
  passages: readonly T[],
): (T & { keywords: string; ownKeywords: string })[] {
  return passages.map((passage, at) => {
    const keywords = keywordText(passage.text);
    return {
      ...passage,
      keywords,
      ownKeywords: ownKeywordText(passages[at - 1]?.text, passage.text, keywords),
    };
  });
}

/** What a keyword job gives back for each of a Document's stored Passages, in order. */
export function keywordRows(passages: readonly { seq: number; text: string }[]) {
  return withOwnKeywords(passages).map(({ seq, keywords, ownKeywords }) => ({
    seq,
    keywords,
    ownKeywords,
  }));
}
