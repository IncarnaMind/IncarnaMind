import { workedIndexText } from "../answers/workedCells";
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

const unitsCovering = (
  pages: readonly PageText[],
  pageFrom: number | null,
  pageTo: number | null,
): PageText[] => {
  if (pageFrom === null || pageTo === null) return [];
  return pages.filter((unit) => unit.page !== null && unit.page >= pageFrom && unit.page <= pageTo);
};

const ownOffsetIn = (text: string, own: string): number => {
  if (own === text) return 0;
  const at = text.lastIndexOf(own);
  return at >= 0 ? at : 0;
};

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
  const hasWorked = pages.some((unit) => unit.kind === "rows" && unit.label?.worked !== undefined);
  return buildPassagesWithOwn(pages, parameters).map(({ ownText, ...passage }) => {
    const rangeUnits = hasWorked ? unitsCovering(pages, passage.pageFrom, passage.pageTo) : [];
    const fullText =
      rangeUnits.length > 0
        ? workedIndexText(passage.text, passage.text, rangeUnits, 0)
        : passage.text;
    const ownSource =
      ownText === passage.text
        ? fullText
        : rangeUnits.length > 0
          ? workedIndexText(ownText, passage.text, rangeUnits, ownOffsetIn(passage.text, ownText))
          : ownText;
    const keywords = keywordText(fullText);
    return {
      ...passage,
      keywords,
      ownKeywords: ownSource === fullText ? keywords : keywordText(ownSource),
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
  units: readonly PageText[] = [],
): string {
  const own = ownTextAfter(previous, text);
  if (own === text) return keywords;
  const source = units.length > 0 ? workedIndexText(own, text, units, ownOffsetIn(text, own)) : own;
  return keywordText(source);
}

/** Each Passage of one Document, in order, with the words of its whole text and of its own part. */
export function withOwnKeywords<
  T extends { text: string; pageFrom?: number | null; pageTo?: number | null },
>(
  passages: readonly T[],
  units: readonly PageText[] = [],
): (T & { keywords: string; ownKeywords: string })[] {
  const hasWorked = units.some((unit) => unit.kind === "rows" && unit.label?.worked !== undefined);
  return passages.map((passage, at) => {
    const rangeUnits = hasWorked
      ? unitsCovering(units, passage.pageFrom ?? null, passage.pageTo ?? null)
      : [];
    const fullText =
      rangeUnits.length > 0
        ? workedIndexText(passage.text, passage.text, rangeUnits, 0)
        : passage.text;
    const keywords = keywordText(fullText);
    return {
      ...passage,
      keywords,
      ownKeywords: ownKeywordText(passages[at - 1]?.text, passage.text, keywords, rangeUnits),
    };
  });
}

export interface KeywordJobPassage {
  seq: number;
  text: string;
  pageFrom?: number | null;
  pageTo?: number | null;
  extra?: string;
}

/** What a keyword job gives back for each of a Document's stored Passages, in order. */
export function keywordRows(
  passages: readonly KeywordJobPassage[],
  units: readonly PageText[] = [],
) {
  return withOwnKeywords(passages, units).map(({ seq, keywords, ownKeywords, extra }) => {
    const extraKeywords = extra ? keywordText(extra) : "";
    if (!extraKeywords) return { seq, keywords, ownKeywords };
    return {
      seq,
      keywords: keywords ? `${keywords} ${extraKeywords}` : extraKeywords,
      ownKeywords: ownKeywords ? `${ownKeywords} ${extraKeywords}` : extraKeywords,
    };
  });
}
