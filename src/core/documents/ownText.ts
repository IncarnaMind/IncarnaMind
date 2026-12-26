import { keywordText } from "./keywords";
import {
  type BuiltPassage,
  groupOf,
  layOut,
  PASSAGE_PARAMETERS,
  type PageText,
  type PassageParameters,
  repeatedStart,
  textRanges,
} from "./passages";

/** A built Passage with the text it adds past what it repeats of the Passage before it (#3989). */
export interface BuiltPassageWithOwn extends BuiltPassage {
  ownText: string;
}

/**
 * Like `buildPassages`, also returning each Passage's own text from exact sheet-scoped `textRanges`
 * offsets so a repeated prefix across workbook sheet boundaries is never trimmed (#3989).
 */
export function buildPassagesWithOwn(
  pages: readonly PageText[],
  parameters: PassageParameters = PASSAGE_PARAMETERS,
): BuiltPassageWithOwn[] {
  const { maxTokens, overlapTokens, windowSize, windowStep } = parameters;
  const groups: PageText[][] = [];
  for (const page of pages) {
    const current = groups.at(-1);
    if (current && groupOf(current[0] as PageText) === groupOf(page)) current.push(page);
    else groups.push([page]);
  }
  const spans = groups.flatMap((group) => {
    const { text, pageAt } = layOut(group);
    const ranges = textRanges(text, maxTokens, overlapTokens);
    return ranges.map(({ start, end }, index) => {
      const ownFrom = Math.max(start, ranges[index - 1]?.end ?? 0);
      return {
        pageFrom: pageAt(start)?.page ?? null,
        pageTo: pageAt(end - 1)?.page ?? null,
        text: text.slice(start, end).trim(),
        ownText: text.slice(ownFrom, end).trim(),
      };
    });
  });
  const window: number[] = [];
  return spans.map((span, position) => {
    window.push(position);
    if (window.length > windowSize) window.splice(0, windowStep);
    return {
      position,
      ...span,
      windowFrom: window[0] ?? 0,
      windowTo: position,
    };
  });
}

/** Builds a Document's Passages with full and non-overlapping keywords from exact range offsets. */
export function buildPassagesWithKeywords(
  pages: readonly PageText[],
  parameters: PassageParameters = PASSAGE_PARAMETERS,
): (BuiltPassage & { keywords: string; ownKeywords: string })[] {
  return buildPassagesWithOwn(pages, parameters).map(({ ownText, ...passage }) => {
    const keywords = keywordText(passage.text);
    return {
      ...passage,
      keywords,
      ownKeywords: ownText === passage.text ? keywords : keywordText(ownText),
    };
  });
}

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
export function keywordRows(passages: readonly { seq: number; text: string; extra?: string }[]) {
  return withOwnKeywords(passages).map(({ seq, keywords, ownKeywords, extra }) => {
    const extraKeywords = extra ? keywordText(extra) : "";
    if (!extraKeywords) return { seq, keywords, ownKeywords };
    return {
      seq,
      keywords: keywords ? `${keywords} ${extraKeywords}` : extraKeywords,
      ownKeywords: ownKeywords ? `${ownKeywords} ${extraKeywords}` : extraKeywords,
    };
  });
}
