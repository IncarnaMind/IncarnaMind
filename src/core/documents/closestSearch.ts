/**
 * Local scoped closest-Passage search for pre-seeding Note conversation requests (#4854).
 *
 * Uses the same FTS5 index (`passages_fts`, `document_names_fts`), local vector index, duplicate
 * collapsing (`distinctPassages`) and reciprocal rank fusion (`fuseRankings`) as `documents.search`
 * and the answer search, scoped to the conversation's reach before searching and filtered by a
 * score-based closeness rule so rank order alone never surfaces unrelated Passages.
 */
import type { Database } from "../storage";
import { keywordQuery, keywordTerms, keywordText } from "./keywords";
import {
  DOCUMENT_NAME_WEIGHT,
  distinctPassages,
  fuseRankings,
  HYBRID_CANDIDATES,
  keywordOnlyPassages,
} from "./search";
import { passageCatalog } from "./searchCatalog";
import type { VectorHit } from "./vectors";

/** Minimum -bm25 magnitude for a single matched term once the index holds enough rows for IDF. */
export const MIN_SINGLE_TERM_BM25 = 1.8;
/** Below this row count, FTS5's IDF cannot reach `MIN_SINGLE_TERM_BM25` even for unique terms. */
export const MIN_IDF_CORPUS_ROWS = 5;
/** Minimum cosine similarity for a local vector hit on wide-spread embedding spaces. */
export const MIN_VECTOR_SCORE = 0.35;
/** Background floor above which cosine scores sit in a narrow cone (e.g. multilingual-e5-small). */
export const NARROW_CONE_BACKGROUND = 0.6;
/** Minimum cosine similarity and margin above background for narrow-cone embedding spaces. */
export const NARROW_CONE_MIN_SCORE = 0.78;
export const NARROW_CONE_MIN_MARGIN = 0.04;

const KEYWORD_CANDIDATE_POOL = HYBRID_CANDIDATES * 2;

export interface ClosestPassageHit {
  readonly seq: number;
  readonly passageId: string;
  readonly documentId: string;
  readonly documentName: string;
  readonly contentHash: string;
  readonly pageFrom: number | null;
  readonly pageTo: number | null;
  readonly position: number;
  readonly text: string;
  readonly keywordScore: number | null;
  readonly vectorScore: number | null;
}

export interface ClosestPassagesResult {
  readonly hits: readonly ClosestPassageHit[];
  readonly unsearchedDocuments: number;
}

/** Counts how many distinct query terms appear as exact tokens/phrases in `indexedText`. */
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
 * Whether an FTS5 keyword hit is genuinely close rather than a casual hit on one common word.
 *
 * - Two or more distinct non-stopword query terms matching in the Passage (or its Document name)
 *   always counts as close.
 * - A single matched term counts as close when `-bm25 >= MIN_SINGLE_TERM_BM25` (specific/rare or
 *   repeated), or when the index has fewer than `MIN_IDF_CORPUS_ROWS` rows so IDF is small.
 */
export function isKeywordHitClose(input: {
  readonly matchedTerms: number;
  readonly bm25Score: number;
  readonly corpusRows: number;
}): boolean {
  if (input.matchedTerms <= 0) return false;
  if (input.matchedTerms >= 2) return true;
  if (input.corpusRows < MIN_IDF_CORPUS_ROWS) return input.bm25Score < 0;
  return -input.bm25Score >= MIN_SINGLE_TERM_BM25;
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

interface ScopedKeywordHit {
  readonly seq: number;
  readonly documentId: string;
  readonly position: number;
  readonly score: number;
  readonly textScore: number | null;
  readonly nameScore: number | null;
}

function scopedKeywordCandidates(
  db: Database,
  match: string,
  sqlScope: readonly string[] | undefined,
): ScopedKeywordHit[] {
  const scopeJson = sqlScope ? JSON.stringify(sqlScope) : null;
  const nameClause = sqlScope ? "AND d.id IN (SELECT value FROM json_each(?))" : "";
  const passageClause = sqlScope ? "AND p.document_id IN (SELECT value FROM json_each(?))" : "";
  const scopeParam = scopeJson !== null ? [scopeJson] : [];

  const nameScores = new Map(
    db
      .all<{ documentId: string; score: number }>(
        `SELECT n.document_id AS documentId, bm25(document_names_fts) AS score
         FROM document_names_fts n
         JOIN documents d ON d.id = n.document_id
         WHERE document_names_fts MATCH ? AND d.deleted_at IS NULL AND d.processing_version != 0
           AND d.file_status <> 'missing' ${nameClause}`,
        [match, ...scopeParam],
      )
      .map((row) => [row.documentId, row.score]),
  );

  const best = new Map<
    number,
    {
      documentId: string;
      position: number;
      score: number;
      textScore: number | null;
      nameScore: number | null;
    }
  >();
  for (const row of db.all<{ seq: number; documentId: string; position: number; score: number }>(
    `SELECT p.seq, p.document_id AS documentId, p.position, bm25(passages_fts) AS score
     FROM passages_fts
     JOIN passages p ON p.seq = passages_fts.rowid
     JOIN documents d ON d.id = p.document_id
     WHERE passages_fts MATCH ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL
       AND d.processing_version != 0 AND d.file_status <> 'missing' ${passageClause}
     ORDER BY score, p.position, p.seq
     LIMIT ?`,
    [match, ...scopeParam, BigInt(KEYWORD_CANDIDATE_POOL)],
  )) {
    const rawName = nameScores.get(row.documentId) ?? null;
    const total = row.score + DOCUMENT_NAME_WEIGHT * (rawName ?? 0);
    best.set(row.seq, {
      documentId: row.documentId,
      position: row.position,
      score: total,
      textScore: row.score,
      nameScore: rawName,
    });
  }

  if (nameScores.size > 0) {
    const nameIds = [...nameScores.entries()]
      .sort((a, b) => a[1] - b[1])
      .slice(0, HYBRID_CANDIDATES)
      .map(([id]) => id);
    for (const row of db.all<{ seq: number; documentId: string; position: number }>(
      `SELECT p.seq, p.document_id AS documentId, p.position
       FROM passages p
       WHERE p.document_id IN (SELECT value FROM json_each(?))
         AND p.deleted_at IS NULL
         AND p.position = (
           SELECT min(p2.position) FROM passages p2
           WHERE p2.document_id = p.document_id AND p2.deleted_at IS NULL
         )`,
      [JSON.stringify(nameIds)],
    )) {
      if (best.has(row.seq)) continue;
      const rawName = nameScores.get(row.documentId) ?? 0;
      best.set(row.seq, {
        documentId: row.documentId,
        position: row.position,
        score: DOCUMENT_NAME_WEIGHT * rawName,
        textScore: null,
        nameScore: rawName,
      });
    }
  }

  return [...best.entries()]
    .map(([seq, hit]) => ({ seq, ...hit }))
    .sort((a, b) => a.score - b.score || a.position - b.position || a.seq - b.seq)
    .slice(0, HYBRID_CANDIDATES);
}

interface PassageRow {
  seq: number;
  passage_id: string;
  document_id: string;
  document_name: string;
  content_hash: string;
  page_from: number | null;
  page_to: number | null;
  position: number;
  text: string;
}

function loadPassages(db: Database, seqs: readonly number[]): Map<number, PassageRow> {
  if (seqs.length === 0) return new Map();
  const rows = db.all<PassageRow>(
    `SELECT p.seq, p.id AS passage_id, p.document_id, d.name AS document_name,
       coalesce(p.content_hash, d.content_hash) AS content_hash,
       p.page_from, p.page_to, p.position, p.text
     FROM passages p JOIN documents d ON d.id = p.document_id
     WHERE p.seq IN (SELECT value FROM json_each(?))
       AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0`,
    [JSON.stringify(seqs)],
  );
  return new Map(rows.map((row) => [row.seq, row]));
}

function countUnsearched(db: Database, documentIds: readonly string[]): number {
  if (documentIds.length === 0) return 0;
  const row = db.get<{ live: number; ready: number | null }>(
    `SELECT count(*) AS live,
       sum(CASE WHEN d.file_status <> 'missing' AND d.processing_version != 0
         AND EXISTS (SELECT 1 FROM passages p WHERE p.document_id = d.id AND p.deleted_at IS NULL)
         THEN 1 ELSE 0 END) AS ready
     FROM documents d
     WHERE d.deleted_at IS NULL AND d.id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify([...new Set(documentIds)])],
  );
  if (!row) return 0;
  return Math.max(0, Number(row.live) - Number(row.ready ?? 0));
}

export async function searchClosestPassages(deps: {
  readonly db: Database;
  readonly query: string;
  readonly documentIds: readonly string[];
  readonly limit: number;
  readonly modelId: string;
  searchScope(documentIds: readonly string[] | undefined, sources: boolean): string[] | undefined;
  localQueryVector(query: string): Promise<Float32Array | null>;
  searchVectors(query: Float32Array, limit: number, documentIds?: readonly string[]): VectorHit[];
}): Promise<ClosestPassagesResult> {
  const { db, query, documentIds, limit } = deps;
  if (documentIds.length === 0 || query.trim() === "" || limit <= 0) {
    return { hits: [], unsearchedDocuments: countUnsearched(db, documentIds) };
  }
  const unsearchedDocuments = countUnsearched(db, documentIds);
  const scope = deps.searchScope(documentIds, false) ?? [];
  if (scope.length === 0) return { hits: [], unsearchedDocuments };

  // When scope covers every non-missing Document, skip the json_each join without widening reach.
  const allNonMissing =
    deps.searchScope(undefined, false) === undefined &&
    scope.length ===
      Number(
        db.get<{ c: number }>(
          "SELECT count(*) AS c FROM documents WHERE deleted_at IS NULL AND file_status <> 'missing'",
        )?.c ?? 0,
      );
  const sqlScope = allNonMissing ? undefined : scope;

  const vector = await deps.localQueryVector(query);
  const terms = keywordTerms(query);
  const match = keywordQuery(query);
  const rawKeyword = match ? scopedKeywordCandidates(db, match, sqlScope) : [];

  const catalog = rawKeyword.length > 0 ? passageCatalog(db) : null;
  const totalPassages = catalog?.totalPassages ?? 0;
  const totalDocs = catalog?.totalNameRows ?? 0;

  const rawBySeq = loadPassages(
    db,
    rawKeyword.map((each) => each.seq),
  );
  const closeKeyword = rawKeyword.filter((hit) => {
    const row = rawBySeq.get(hit.seq);
    if (!row) return false;
    const matchedTerms = countMatchedTerms(terms, row.text, row.document_name);
    const corpusRows = hit.textScore !== null ? totalPassages : totalDocs;
    return isKeywordHitClose({ matchedTerms, bm25Score: hit.score, corpusRows });
  });

  const rawVector = vector ? deps.searchVectors(vector, HYBRID_CANDIDATES, scope) : [];
  const closeVector = filterCloseVectorHits(rawVector);

  if (closeKeyword.length === 0 && closeVector.length === 0) {
    return { hits: [], unsearchedDocuments };
  }

  const keywordScoreBySeq = new Map(closeKeyword.map((each) => [each.seq, each.score]));
  const vectorScoreBySeq = new Map(closeVector.map((each) => [each.seq, each.score]));
  const lists = distinctPassages(db, [
    closeKeyword.map((each) => each.seq),
    closeVector.map((each) => each.seq),
  ]);
  const keywordOnly =
    closeVector.length > 0 ? keywordOnlyPassages(db, lists[0] ?? [], deps.modelId) : undefined;
  const fused = fuseRankings(lists, limit, keywordOnly);
  const missingSeqs = fused.filter((seq) => !rawBySeq.has(seq));
  if (missingSeqs.length > 0) {
    for (const [seq, row] of loadPassages(db, missingSeqs)) rawBySeq.set(seq, row);
  }

  const hits: ClosestPassageHit[] = [];
  for (const seq of fused) {
    const row = rawBySeq.get(seq);
    if (!row) continue;
    hits.push({
      seq: row.seq,
      passageId: row.passage_id,
      documentId: row.document_id,
      documentName: row.document_name,
      contentHash: row.content_hash,
      pageFrom: row.page_from,
      pageTo: row.page_to,
      position: row.position,
      text: row.text,
      keywordScore: keywordScoreBySeq.get(seq) ?? null,
      vectorScore: vectorScoreBySeq.get(seq) ?? null,
    });
  }
  return { hits, unsearchedDocuments };
}
