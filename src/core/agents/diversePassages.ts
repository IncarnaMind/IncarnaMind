import { matchingTerms } from "../answers/citing";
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

/** Character offsets into a Passage's text. */
type Span = { start: number; end: number };

/** The part of a Passage's text a check is shown. */
type ShownWindow<P> = (passage: P) => Span;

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

/**
 * The best Document's second Passage (#4346): its next-ranked, unless that one matches `terms` but
 * shows nothing of them `first` doesn't; then the next in rank that does, and with none the
 * next-ranked still. A Passage that shows no match never takes a match's place.
 */
function secondPassageOf<P extends DiversePassageCandidate>(
  bucket: readonly P[] | undefined,
  terms: readonly string[],
  windowOf: (passage: P) => Span,
): P | undefined {
  const first = bucket?.[0];
  const second = bucket?.[1];
  if (!first || !second) return undefined;
  const matches = (passage: P) =>
    passage.text !== undefined && matchingTerms(terms, passage.text).length > 0;
  if (bucket.length < 3 || !matches(second) || showsMore(first, second, terms, windowOf)) {
    return second;
  }
  return (
    bucket.slice(2).find((each) => matches(each) && showsMore(first, each, terms, windowOf)) ??
    second
  );
}

/**
 * Selects up to `limit` searched Passages: the best-ranked Passage from each of the top two
 * matching Documents, then each one's second Passage (or, where that shows no match of
 * `searchTerms` the first doesn't, the next that does, `shownWindow` giving what each shows:
 * #4346), and only then a third Document or remaining Passages in rank order (#4322).
 */
export function pickDiversePassages<P extends DiversePassageCandidate>(
  passages: readonly P[],
  limit: number,
  searchTerms: readonly string[] = [],
  shownWindow?: ShownWindow<P>,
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
    if (picked.length < limit) take(secondPassageOf(queues[0], searchTerms, windowOf));
    if (picked.length < limit) take(secondPassageOf(queues[1], searchTerms, windowOf));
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
): P[] =>
  pickDiversePassages(
    (passages ?? []).filter((passage) => inScope.has(passage.documentId)),
    CHECK_SEARCHED_PASSAGES,
    searchTerms,
    shownWindow,
  );
