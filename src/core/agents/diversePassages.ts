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

/** The part of a Passage's text a check is shown, as character offsets. */
type ShownWindow<P> = (passage: P) => { start: number; end: number };

function matchesSearchTerms(text: string, terms: readonly string[]): boolean {
  if (terms.length === 0 || text.trim() === "") return false;
  const padded = ` ${keywordText(text)} `;
  return terms.some((term) => padded.includes(` ${term} `));
}

/**
 * Whether `second`, the Passage just before or after `first`, matches `terms` only in the overlap
 * the two share and that `first` shows, so giving it adds nothing the first does not hold.
 */
function isOverlappingCopy<P extends DiversePassageCandidate>(
  first: P,
  second: P,
  terms: readonly string[],
  shownWindow?: ShownWindow<P>,
): boolean {
  if (
    terms.length === 0 ||
    first.position === undefined ||
    second.position === undefined ||
    first.text === undefined ||
    second.text === undefined ||
    Math.abs(second.position - first.position) !== 1
  ) {
    return false;
  }
  const window = shownWindow ? shownWindow(first) : { start: 0, end: first.text.length };
  let shownFrom: number;
  let shownTo: number;
  if (second.position === first.position + 1) {
    const overlap = repeatedStart(first.text, second.text);
    if (overlap === 0) return false;
    const overlapStartInFirst = first.text.length - overlap;
    shownFrom = Math.max(0, window.start - overlapStartInFirst);
    shownTo = Math.max(shownFrom, Math.min(overlap, window.end - overlapStartInFirst));
  } else {
    const overlap = repeatedStart(second.text, first.text);
    if (overlap === 0) return false;
    const overlapStartInSecond = second.text.length - overlap;
    shownFrom = overlapStartInSecond + Math.min(overlap, window.start);
    shownTo = overlapStartInSecond + Math.min(overlap, Math.max(window.start, window.end));
  }
  if (shownTo <= shownFrom) return false;
  const shown = second.text.slice(shownFrom, shownTo);
  const unshownBefore = second.text.slice(0, shownFrom);
  const unshownAfter = second.text.slice(shownTo);
  return (
    matchesSearchTerms(shown, terms) &&
    !matchesSearchTerms(unshownBefore, terms) &&
    !matchesSearchTerms(unshownAfter, terms)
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
  return isOverlappingCopy(first, second, terms, shownWindow) ? (bucket[2] ?? second) : second;
}

/**
 * Selects up to `limit` searched Passages: the best-ranked Passage from each of the top two
 * matching Documents, then the best Document's next-ranked Passage (skipping an adjacent
 * overlapping copy whose text outside what the first Passage shows does not match `searchTerms`,
 * or taking the second Document's next Passage when the best Document has only one), and only then
 * a third Document or remaining Passages in rank order (#4322).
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
