/**
 * Reciprocal rank fusion for hybrid Passage search (ADR-0009). Kept separate from `./search` so
 * pure search-tool helpers can fuse ranked lists without pulling in Document processing.
 */

/** Reciprocal rank fusion's k: a Passage at rank r (from 1) in a list scores 1 / (k + r). */
export const RRF_K = 60;

/** How many results each list hands to a hybrid search. */
export const HYBRID_CANDIDATES = 50;

/** A Passage's `seq` and its fused score: higher is better. */
export interface ScoredSeq {
  seq: number;
  score: number;
}

/**
 * Fuses ranked lists of `seq`s by reciprocal rank fusion: the best `limit`,
 * best first, with their fused scores.
 *
 * `keywordOnly` are Passages that only the first list, keyword search's, can
 * hold (see `keywordOnlyPassages`): their rank there counts once for each
 * list that isn't empty, as if vector search had ranked them as keyword
 * search did, so having no vector yet neither drops them nor ranks them below
 * Passages both lists hold. While vector search returns nothing (embeddings
 * are off, or the query couldn't be embedded), nothing changes.
 */
export function fuseRankingScores(
  rankings: readonly (readonly number[])[],
  limit: number,
  keywordOnly: ReadonlySet<number> = new Set(),
): ScoredSeq[] {
  const scores = new Map<number, number>();
  const lists = rankings.filter((ranking) => ranking.length > 0).length;
  rankings.forEach((ranking, list) => {
    ranking.forEach((seq, index) => {
      const counted = list === 0 && keywordOnly.has(seq) ? lists : 1;
      scores.set(seq, (scores.get(seq) ?? 0) + counted / (RRF_K + index + 1));
    });
  });
  // Ties keep the order of first appearance: the keyword list's order comes first.
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([seq, score]) => ({ seq, score }));
}

/** Fuses ranked lists of `seq`s by reciprocal rank fusion: the best `limit`, best first. */
export function fuseRankings(
  rankings: readonly (readonly number[])[],
  limit: number,
  keywordOnly?: ReadonlySet<number>,
): number[] {
  return fuseRankingScores(rankings, limit, keywordOnly).map((hit) => hit.seq);
}
