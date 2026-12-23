/**
 * Measured closeness rules for local closest-Passage and Note-Block pre-seeding (#4854).
 *
 * Rank order alone always returns up to five hits, so keyword and local vector hits must clear a
 * corpus-normalized closeness bar to keep greetings and edit requests out while retaining real
 * Document questions in English and Chinese.
 */

import type { Database } from "../storage";
import { keywordText } from "./keywords";
import type { VectorHit } from "./vectors";

export interface ClosestPassage {
  readonly seq: number;
  readonly passageId: string;
  readonly documentId: string;
  readonly documentName: string;
  readonly contentHash: string;
  readonly pageFrom: number | null;
  readonly pageTo: number | null;
  readonly position: number;
  readonly text: string;
}

export function loadClosestPassages(
  db: Database,
  seqs: readonly number[],
): Map<number, ClosestPassage> {
  if (seqs.length === 0) return new Map();
  const rows = db.all<ClosestPassage>(
    `SELECT p.seq, p.id AS passageId, p.document_id AS documentId, d.name AS documentName,
       coalesce(p.content_hash, d.content_hash) AS contentHash,
       p.page_from AS pageFrom, p.page_to AS pageTo, p.position, p.text
     FROM passages p JOIN documents d ON d.id = p.document_id
     WHERE p.seq IN (SELECT value FROM json_each(?))
       AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0`,
    [JSON.stringify(seqs)],
  );
  return new Map(rows.map((row) => [row.seq, row]));
}

/**
 * Minimum corpus-normalized `-bm25 / maxIdf` for a multi-Document keyword hit (#4854).
 * Measured across 17 real EN/ZH PDFs (876 passages): high-coverage (>= 2/3 terms) chatter
 * ("make this shorter") sits at 1.12, lower-coverage chatter ("add two sentences at the end")
 * sits at 1.60, and 55/55 real core and paraphrase questions sit at >= 1.91.
 */
export const MIN_MULTI_DOC_NORM_BM25 = 1.75;
export const MIN_HIGH_COVERAGE_NORM_BM25 = 1.4;
/** Below this row count, FTS5's IDF cannot meaningfully separate specific from common terms. */
export const MIN_IDF_CORPUS_ROWS = 5;
/** Minimum cosine similarity for a local vector hit on wide-spread embedding spaces. */
export const MIN_VECTOR_SCORE = 0.35;
/** Background floor above which cosine scores sit in a narrow cone (e.g. multilingual-e5-small). */
export const NARROW_CONE_BACKGROUND = 0.6;
/** Minimum cosine similarity and margin above background for narrow-cone embedding spaces. */
export const NARROW_CONE_MIN_SCORE = 0.78;
export const NARROW_CONE_MIN_MARGIN = 0.04;

/** Counts how many distinct query terms appear as exact tokens/phrases in `texts`. */
export function countMatchedTerms(terms: readonly string[], ...texts: readonly string[]): number {
  if (terms.length === 0) return 0;
  const haystacks = texts.filter((each) => each !== "").map((each) => ` ${keywordText(each)} `);
  if (haystacks.length === 0) return 0;
  let matched = 0;
  for (const term of terms) {
    const needle = ` ${term} `;
    if (haystacks.some((haystack) => haystack.includes(needle))) matched += 1;
  }
  return matched;
}

/**
 * Whether an FTS5 keyword hit is genuinely close rather than a casual hit on generic words (#4854).
 *
 * - Requires at least two distinct non-stopword query terms matching in the Passage (or its
 *   Document name), eliminating single-word chatter ("hello", "你好", "continue", "继续") and
 *   accidental one-word overlaps ("写短一点", "rewrite this as six points").
 * - Normalizes `-bm25` by the corpus single-occurrence IDF ceiling `ln((N - 0.5) / 1.5)` so the
 *   bar scales across corpora from 5 to 20,000+ rows. Multi-Document corpora require
 *   `norm >= MIN_MULTI_DOC_NORM_BM25`. Single-Document corpora (where a Document's own subject
 *   words appear in >50% of its passages and collapse IDF) and tiny corpora (`< 5` rows) also
 *   accept high query coverage (`>= 3` matched terms, or `>= 2/3` of query terms).
 */
export function isKeywordHitClose(input: {
  readonly matchedTerms: number;
  readonly queryTermCount?: number;
  readonly bm25Score: number;
  readonly corpusRows: number;
  readonly scopedDocuments?: number;
}): boolean {
  if (input.matchedTerms < 2) return false;
  const queryTerms = Math.max(input.queryTermCount ?? input.matchedTerms, input.matchedTerms);
  const highCoverage = input.matchedTerms >= 3 || input.matchedTerms * 3 >= queryTerms * 2;
  if (input.corpusRows < MIN_IDF_CORPUS_ROWS) return highCoverage;
  const maxIdf = Math.log((input.corpusRows - 0.5) / 1.5);
  const norm = maxIdf > 0 ? -input.bm25Score / maxIdf : 0;
  if (norm >= MIN_MULTI_DOC_NORM_BM25) return true;
  if (highCoverage && norm >= MIN_HIGH_COVERAGE_NORM_BM25) return true;
  if (input.scopedDocuments !== undefined && input.scopedDocuments <= 1) return highCoverage;
  return false;
}

/**
 * Keeps only local vector hits that stand meaningfully close to the query rather than taking the
 * top K of rank order regardless of similarity.
 */
export function filterCloseVectorHits(hits: readonly VectorHit[]): VectorHit[] {
  if (hits.length === 0) return [];
  const background = hits.length >= 10 ? (hits[hits.length - 1]?.score ?? 0) : 0;
  const narrowCone = hits.length >= 10 && background >= NARROW_CONE_BACKGROUND;
  return hits.filter((hit) =>
    narrowCone
      ? hit.score >= NARROW_CONE_MIN_SCORE && hit.score - background >= NARROW_CONE_MIN_MARGIN
      : hit.score >= MIN_VECTOR_SCORE,
  );
}
