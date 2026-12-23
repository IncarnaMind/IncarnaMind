import { matchingTerms } from "../answers/citing";
import { keywordText } from "../documents/keywords";
import { PASSAGE_PARAMETERS, repeatedStart } from "../documents/passages";
import type { SearchToolParameters } from "../documents/searchTool";

/** The Passages a search for a drawn sentence's words gives it, beside those its Citations quote. */
export const CHECK_SEARCHED_PASSAGES = 3;
const CHECK_SEARCHED_WINDOWS_PER_DOCUMENT = 2;

/**
 * Search parameters for preloading Check Passages: room for every matching Document's full
 * windows so one multi-Passage Document does not fill the cap before a second Document is reached
 * (#4322).
 */
export const CHECK_PASSAGE_SEARCH_PARAMETERS: Partial<SearchToolParameters> = {
  maxPassages:
    CHECK_SEARCHED_PASSAGES * CHECK_SEARCHED_WINDOWS_PER_DOCUMENT * PASSAGE_PARAMETERS.windowSize,
  maxDocuments: CHECK_SEARCHED_PASSAGES,
  maxWindowsPerDocument: CHECK_SEARCHED_WINDOWS_PER_DOCUMENT,
  candidates: 30,
};

export interface DiversePassageCandidate {
  documentId: string;
  rank?: number;
  position?: number;
  text?: string;
}

export const byRank = <P extends DiversePassageCandidate>(passages: readonly P[]): P[] =>
  [...passages].sort(
    (a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY),
  );

/**
 * One ranking from two searches, each giving its best in turn. A Note's opening lines can tell two
 * Documents apart, and can also be about something else than the sentence, such as what the User
 * typed during a meeting.
 */
export function takeTurns<P extends DiversePassageCandidate & { readonly passageId: string }>(
  first: readonly P[],
  second: readonly P[],
): P[] {
  const best = new Map<string, P>();
  const [own, framed] = [byRank(first), byRank(second)];
  for (let at = 0; at < Math.max(own.length, framed.length); at += 1) {
    for (const passage of [own[at], framed[at]]) {
      if (passage && !best.has(passage.passageId)) {
        best.set(passage.passageId, { ...passage, rank: best.size + 1 });
      }
    }
  }
  return [...best.values()];
}

/** Character offsets into a Passage's text. */
type Span = { start: number; end: number };

/** The part of a Passage's text a check is shown. */
type ShownWindow<P> = (passage: P) => Span;

/** The sheet of its workbook or CSV whose rows a Passage holds; null for a Passage of text. */
export type SheetOf<P> = (passage: P) => string | null;

/** The part of `other` that `first`, the Passage just before or after it, shows of their overlap. */
function shownByFirst<P extends DiversePassageCandidate>(
  first: P,
  other: P,
  windowOf: (passage: P) => Span,
): Span {
  const step =
    first.position === undefined || other.position === undefined
      ? 0
      : other.position - first.position;
  if (first.text === undefined || other.text === undefined || Math.abs(step) !== 1) {
    return { start: 0, end: 0 };
  }
  const overlap =
    step === 1 ? repeatedStart(first.text, other.text) : repeatedStart(other.text, first.text);
  if (overlap === 0) return { start: 0, end: 0 };
  const window = windowOf(first);
  if (step === 1) {
    const overlapStartInFirst = first.text.length - overlap;
    const start = Math.max(0, window.start - overlapStartInFirst);
    return { start, end: Math.max(start, Math.min(overlap, window.end - overlapStartInFirst)) };
  }
  const overlapStartInOther = other.text.length - overlap;
  return {
    start: overlapStartInOther + Math.min(overlap, window.start),
    end: overlapStartInOther + Math.min(overlap, Math.max(window.start, window.end)),
  };
}

/**
 * Whether what the check is shown of `passage` holds one of `terms` that `first` doesn't show of
 * it whole: one outside the part of their overlap `first` shows, or one `first`'s window cuts.
 */
function showsMore<P extends DiversePassageCandidate>(
  first: P,
  passage: P,
  terms: readonly string[],
  windowOf: (passage: P) => Span,
): boolean {
  if (passage.text === undefined) return false;
  const { text } = passage;
  const seen = windowOf(passage);
  const shared = shownByFirst(first, passage, windowOf);
  const cut = (at: number) => Math.min(seen.end, Math.max(seen.start, at));
  const byFirst = new Set(matchingTerms(terms, text.slice(cut(shared.start), cut(shared.end))));
  return (
    matchingTerms(terms, text.slice(seen.start, cut(shared.start))).length > 0 ||
    matchingTerms(terms, text.slice(cut(shared.end), seen.end)).length > 0 ||
    matchingTerms(terms, text.slice(seen.start, seen.end)).some((term) => !byFirst.has(term))
  );
}

const holdsWord = (text: string, terms: readonly string[]): boolean => {
  if (terms.length === 0 || text.trim() === "") return false;
  const padded = ` ${keywordText(text)} `;
  return terms.some((term) => padded.includes(` ${term} `));
};

/**
 * Whether `second`, the Passage just before or after `first`, holds `terms` as whole words only in
 * the part of their overlap that `first` shows: #4328's test, on all of `second`'s text, so that
 * where no shown word tells two Passages apart the pick stays #4328's.
 */
function isOverlappingCopy<P extends DiversePassageCandidate>(
  first: P,
  second: P,
  terms: readonly string[],
  windowOf: (passage: P) => Span,
): boolean {
  if (terms.length === 0 || second.text === undefined) return false;
  const { start, end } = shownByFirst(first, second, windowOf);
  return (
    end > start &&
    holdsWord(second.text.slice(start, end), terms) &&
    !holdsWord(second.text.slice(0, start), terms) &&
    !holdsWord(second.text.slice(end), terms)
  );
}

/**
 * The best Document's second Passage (#4346): the first after the first in rank that shows a word
 * of `terms` the first doesn't show whole; with none, #4328's choice: the next-ranked, unless it is
 * an overlapping copy, then the one after it.
 */
function secondPassageOf<P extends DiversePassageCandidate>(
  bucket: readonly P[] | undefined,
  terms: readonly string[],
  windowOf: (passage: P) => Span,
): P | undefined {
  const first = bucket?.[0];
  const second = bucket?.[1];
  const third = bucket?.[2];
  if (!first || !second || !third) return second;
  const matches = (passage: P) =>
    passage.text !== undefined && matchingTerms(terms, passage.text).length > 0;
  return (
    bucket.slice(1).find((each) => matches(each) && showsMore(first, each, terms, windowOf)) ??
    (isOverlappingCopy(first, second, terms, windowOf) ? third : second)
  );
}

/**
 * A matching Document's Passages without the ones that only bring more rows of the sheet its best
 * is on, showing no word of `terms` the best doesn't. They took the place of the note that gives a
 * sheet's exchange rate (#5098). Another sheet of the workbook can be that note, so it stays.
 */
function withoutMoreRows<P extends DiversePassageCandidate>(
  bucket: readonly P[] | undefined,
  terms: readonly string[],
  windowOf: (passage: P) => Span,
  sheetOf: SheetOf<P>,
): readonly P[] | undefined {
  const first = bucket?.[0];
  const sheet = first ? sheetOf(first) : null;
  if (!bucket || !first || sheet === null) return bucket;
  const shownBy = (passage: P) => {
    const { start, end } = windowOf(passage);
    return matchingTerms(terms, passage.text?.slice(start, end) ?? "");
  };
  const known = new Set(shownBy(first));
  return bucket.filter(
    (each) =>
      each === first || sheetOf(each) !== sheet || shownBy(each).some((term) => !known.has(term)),
  );
}

/**
 * Selects up to `limit` searched Passages: the best-ranked Passage from each of the top two
 * matching Documents, then each one's second Passage (`secondPassageOf`, `shownWindow` giving what
 * each shows: #4346) unless it is only more rows of a sheet (`withoutMoreRows`), and only then a
 * third Document or remaining Passages in rank order (#4322).
 */
export function pickDiversePassages<P extends DiversePassageCandidate>(
  passages: readonly P[],
  limit: number,
  searchTerms: readonly string[] = [],
  shownWindow?: ShownWindow<P>,
  sheetOf: SheetOf<P> = () => null,
): P[] {
  if (limit <= 0 || passages.length === 0) return [];
  const sorted = [...passages].sort(
    (a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY),
  );
  const queues: P[][] = [];
  const byDoc = new Map<string, P[]>();
  for (const passage of sorted) {
    let bucket = byDoc.get(passage.documentId);
    if (!bucket) {
      bucket = [];
      byDoc.set(passage.documentId, bucket);
      queues.push(bucket);
    }
    bucket.push(passage);
  }
  const windows = new Map<P, Span>();
  const windowOf = (passage: P): Span => {
    let window = windows.get(passage);
    if (!window) {
      window = shownWindow ? shownWindow(passage) : { start: 0, end: passage.text?.length ?? 0 };
      windows.set(passage, window);
    }
    return window;
  };
  const picked: P[] = [];
  const seen = new Set<P>();
  const take = (item: P | undefined): void => {
    if (item === undefined || seen.has(item) || picked.length >= limit) return;
    seen.add(item);
    picked.push(item);
  };
  take(queues[0]?.[0]);
  take(queues[1]?.[0]);
  if (queues.length >= 2) {
    for (const bucket of queues.slice(0, 2)) {
      if (picked.length >= limit) break;
      const others = withoutMoreRows(bucket, searchTerms, windowOf, sheetOf);
      take(secondPassageOf(others, searchTerms, windowOf));
    }
  } else {
    take(queues[0]?.[1]);
  }
  for (const bucket of queues.slice(2)) take(bucket[0]);
  for (const passage of sorted) take(passage);
  return picked;
}

export const selectSearchedCheckPassages = <P extends DiversePassageCandidate>(
  passages: readonly P[] | undefined,
  inScope: ReadonlySet<string>,
  searchTerms: readonly string[] = [],
  shownWindow?: ShownWindow<P>,
  sheetOf?: SheetOf<P>,
): P[] =>
  pickDiversePassages(
    (passages ?? []).filter((passage) => inScope.has(passage.documentId)),
    CHECK_SEARCHED_PASSAGES,
    searchTerms,
    shownWindow,
    sheetOf,
  );
