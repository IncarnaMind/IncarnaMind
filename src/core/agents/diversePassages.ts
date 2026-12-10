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

/** Character offsets into a Passage's text. */
type Span = { start: number; end: number };

/** The part of a Passage's text a check is shown. */
type ShownWindow<P> = (passage: P) => Span;

function matchesSearchTerms(text: string, terms: readonly string[]): boolean {
  if (terms.length === 0 || text.trim() === "") return false;
  const padded = ` ${keywordText(text)} `;
  return terms.some((term) => padded.includes(` ${term} `));
}

/** The part of `second` that `first`, the Passage just before or after it, shows of their overlap. */
function shownByFirst(
  first: DiversePassageCandidate,
  second: DiversePassageCandidate,
  window: Span,
): Span {
  if (first.text === undefined || second.text === undefined) return { start: 0, end: 0 };
  const step =
    first.position === undefined || second.position === undefined
      ? 0
      : second.position - first.position;
  if (step === 1) {
    const overlap = repeatedStart(first.text, second.text);
    const overlapStartInFirst = first.text.length - overlap;
    const start = Math.max(0, window.start - overlapStartInFirst);
    return { start, end: Math.max(start, Math.min(overlap, window.end - overlapStartInFirst)) };
  }
  if (step === -1) {
    const overlap = repeatedStart(second.text, first.text);
    const overlapStartInSecond = second.text.length - overlap;
    return {
      start: overlapStartInSecond + Math.min(overlap, window.start),
      end: overlapStartInSecond + Math.min(overlap, Math.max(window.start, window.end)),
    };
  }
  return { start: 0, end: 0 };
}

/**
 * Whether `second` matches `terms` but shows nothing that matches them beyond what `first` shows
 * of the overlap the two share when they are neighbours, so giving it adds nothing the check sees.
 */
function addsNothingShown<P extends DiversePassageCandidate>(
  first: P,
  second: P,
  terms: readonly string[],
  shownWindow?: ShownWindow<P>,
): boolean {
  if (first.text === undefined || second.text === undefined) return false;
  if (!matchesSearchTerms(second.text, terms)) return false;
  const window = shownWindow ? shownWindow(first) : { start: 0, end: first.text.length };
  const seen = shownWindow ? shownWindow(second) : { start: 0, end: second.text.length };
  const shared = shownByFirst(first, second, window);
  const cut = (at: number) => Math.min(seen.end, Math.max(seen.start, at));
  return (
    !matchesSearchTerms(second.text.slice(seen.start, cut(shared.start)), terms) &&
    !matchesSearchTerms(second.text.slice(cut(shared.end), seen.end), terms)
  );
}

function secondPassageOf<P extends DiversePassageCandidate>(
  bucket: readonly P[] | undefined,
  terms: readonly string[],
  shownWindow?: ShownWindow<P>,
): P | undefined {
  const first = bucket?.[0];
  const second = bucket?.[1];
  if (!first || !second) return undefined;
  return addsNothingShown(first, second, terms, shownWindow) ? (bucket[2] ?? second) : second;
}

/**
 * Selects up to `limit` searched Passages: the best-ranked Passage from each of the top two
 * matching Documents, then the best Document's next-ranked Passage (skipping one that matches
 * `searchTerms` but shows no match beyond what the first Passage shows, with `shownWindow` giving
 * what each shows (#4346), or taking the second Document's next Passage when the best Document has
 * only one), and only then a third Document or remaining Passages in rank order (#4322).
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
    take(secondPassageOf(queues[0], searchTerms, shownWindow));
    take(secondPassageOf(queues[1], searchTerms, shownWindow));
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
