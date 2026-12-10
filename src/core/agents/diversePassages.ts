import { PASSAGE_PARAMETERS } from "../documents/passages";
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

/**
 * Selects up to `limit` searched Passages: the best-ranked Passage from each of the top two
 * matching Documents, then the best Document's next-ranked Passage (or the second Document's when
 * the best Document has only one) so top-two Documents keep their neighbour, and only then a third
 * Document or remaining Passages in rank order (#4322).
 */
export function pickDiversePassages<P extends { documentId: string; rank?: number }>(
  passages: readonly P[],
  limit: number,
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
  take(queues[0]?.[1]);
  take(queues[1]?.[1]);
  for (const bucket of queues.slice(2)) take(bucket[0]);
  for (const passage of sorted) take(passage);
  return picked;
}

export const selectSearchedCheckPassages = <P extends { documentId: string; rank?: number }>(
  passages: readonly P[] | undefined,
  inScope: ReadonlySet<string>,
): P[] =>
  pickDiversePassages(
    (passages ?? []).filter((passage) => inScope.has(passage.documentId)),
    CHECK_SEARCHED_PASSAGES,
  );
