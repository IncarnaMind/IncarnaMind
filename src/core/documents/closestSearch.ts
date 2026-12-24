/**
 * Local scoped closest-Passage search for pre-seeding Note conversation requests (#4854).
 *
 * Uses the same FTS5 index (`passages_fts`, `document_names_fts`), local vector index, duplicate
 * collapsing (`distinctPassages`) and reciprocal rank fusion (`fuseRankings`) as `documents.search`
 * and the answer search, scoped to the conversation's reach before searching and filtered by a
 * score-based closeness rule so rank order alone never surfaces unrelated Passages.
 */
import type { Database } from "../storage";
import {
  type ClosestPassage,
  countMatchedTerms,
  filterCloseVectorHits,
  isKeywordHitClose,
  loadClosestPassages,
} from "./closestCloseness";
import { bestInOrder } from "./documentOrder";
import type { EmbeddingSlot } from "./embeddingSlots";
import { keywordQueryFromTerms, keywordTerms } from "./keywords";
import {
  DOCUMENT_NAME_WEIGHT,
  distinctPassages,
  fuseRankings,
  HYBRID_CANDIDATES,
  keywordOnlyPassages,
} from "./search";
import { passageCatalog } from "./searchCatalog";
import type { VectorHit } from "./vectors";

export * from "./closestCloseness";

const KEYWORD_CANDIDATE_POOL = HYBRID_CANDIDATES * 2;

export interface ClosestPassageHit extends ClosestPassage {
  readonly keywordScore: number | null;
}

export interface ClosestPassagesResult {
  readonly hits: readonly ClosestPassageHit[];
  readonly searchedDocumentIds: readonly string[];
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

  const best = new Map<number, Omit<ScopedKeywordHit, "seq">>();
  for (const row of db.all<{ seq: number; documentId: string; position: number; score: number }>(
    `SELECT p.seq, p.document_id AS documentId, p.position, bm25(passages_fts) AS score
     FROM passages_fts
     JOIN passages p ON p.seq = passages_fts.rowid
     JOIN documents d ON d.id = p.document_id
     WHERE passages_fts MATCH ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL
       AND d.processing_version != 0 AND d.file_status <> 'missing' ${passageClause}
     ORDER BY score, p.position, d.name, d.path, p.seq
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
    const nameIds = bestInOrder(
      db,
      [...nameScores.entries()].map(([documentId, score]) => ({ documentId, score })),
      HYBRID_CANDIDATES,
      (a, b) => a.score - b.score,
    ).map(({ documentId }) => documentId);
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

  return bestInOrder(
    db,
    [...best.entries()].map(([seq, hit]) => ({ seq, ...hit })),
    HYBRID_CANDIDATES,
    (a, b) => a.score - b.score || a.position - b.position,
  );
}

/** Which of `documentIds` have Passages to search. */
const readyAmong = (db: Database, documentIds: readonly string[]): string[] =>
  db
    .all<{ id: string }>(
      `SELECT d.id FROM documents d
       WHERE d.deleted_at IS NULL AND d.id IN (SELECT value FROM json_each(?))
         AND d.file_status <> 'missing' AND d.processing_version != 0
         AND EXISTS (SELECT 1 FROM passages p WHERE p.document_id = d.id AND p.deleted_at IS NULL)`,
      [JSON.stringify([...new Set(documentIds)])],
    )
    .map((row) => row.id);

export async function searchClosestPassages(deps: {
  readonly db: Database;
  readonly query: string;
  readonly documentIds: readonly string[];
  readonly limit: number;
  readonly modelId: string;
  readonly slot?: EmbeddingSlot;
  searchScope(documentIds: readonly string[] | undefined, sources: boolean): string[] | undefined;
  localQueryVector(query: string): Promise<Float32Array | null>;
  searchVectors(query: Float32Array, limit: number, documentIds?: readonly string[]): VectorHit[];
}): Promise<ClosestPassagesResult> {
  const { db, query, documentIds, limit } = deps;
  if (documentIds.length === 0 || query.trim() === "" || limit <= 0) {
    return { hits: [], searchedDocumentIds: [] };
  }
  const scope = deps.searchScope(documentIds, false) ?? [];
  if (scope.length === 0) return { hits: [], searchedDocumentIds: [] };
  const scopeSet = new Set(scope);
  const searchedDocumentIds = readyAmong(db, documentIds).filter((id) => scopeSet.has(id));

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
  const match = keywordQueryFromTerms(terms);
  const rawKeyword = match ? scopedKeywordCandidates(db, match, sqlScope) : [];

  const catalog = rawKeyword.length > 0 ? passageCatalog(db) : null;
  const totalPassages = catalog?.totalPassages ?? 0;
  const totalDocs = catalog?.totalNameRows ?? 0;

  const rawBySeq = loadClosestPassages(
    db,
    rawKeyword.map((each) => each.seq),
  );
  const closeKeyword = rawKeyword.filter((hit) => {
    const row = rawBySeq.get(hit.seq);
    if (!row) return false;
    const matchedTerms = countMatchedTerms(terms, row.text, row.documentName);
    const corpusRows = hit.textScore !== null ? totalPassages : totalDocs;
    const bm25Score = hit.textScore !== null ? hit.score : (hit.nameScore ?? hit.score);
    return isKeywordHitClose({
      matchedTerms,
      queryTermCount: terms.length,
      bm25Score,
      corpusRows,
      scopedDocuments: scope.length,
    });
  });

  const rawVector = vector ? deps.searchVectors(vector, HYBRID_CANDIDATES, scope) : [];
  const closeVector = filterCloseVectorHits(rawVector);

  if (closeKeyword.length === 0 && closeVector.length === 0) {
    return { hits: [], searchedDocumentIds };
  }

  const keywordScoreBySeq = new Map(closeKeyword.map((each) => [each.seq, each.score]));
  const lists = distinctPassages(db, [
    closeKeyword.map((each) => each.seq),
    closeVector.map((each) => each.seq),
  ]);
  const keywordOnly =
    closeVector.length > 0
      ? keywordOnlyPassages(db, lists[0] ?? [], deps.modelId, deps.slot)
      : undefined;
  const fused = fuseRankings(lists, limit, keywordOnly);
  const missingSeqs = fused.filter((seq) => !rawBySeq.has(seq));
  if (missingSeqs.length > 0) {
    for (const [seq, row] of loadClosestPassages(db, missingSeqs)) rawBySeq.set(seq, row);
  }
  const hits = fused.flatMap((seq) => {
    const row = rawBySeq.get(seq);
    return row ? [{ ...row, keywordScore: keywordScoreBySeq.get(seq) ?? null }] : [];
  });
  return { hits, searchedDocumentIds };
}

/** Factory used by `createDocuments` for local scoped closest-Passage search (#4854). */
export function createClosestPassages(ctx: {
  readonly db: Database;
  readonly searchScope: (
    documentIds: readonly string[] | undefined,
    sources: boolean,
  ) => string[] | undefined;
  readonly vectors: {
    search(query: Float32Array, limit: number, documentIds?: readonly string[]): VectorHit[];
  };
  readonly queryVector: (
    text: string,
    mode: "hybrid",
    silent: boolean,
    retryOnFlip?: boolean,
  ) => Promise<Float32Array | null>;
  readonly state: () => {
    readonly model: {
      readonly id: string;
      readonly activeSlot?: EmbeddingSlot;
      isLocal?(): boolean;
    };
    readonly closed: boolean;
  };
}) {
  return (
    query: string,
    documentIds: readonly string[],
    limit = 12,
  ): Promise<ClosestPassagesResult> => {
    const { model } = ctx.state();
    return searchClosestPassages({
      db: ctx.db,
      query,
      documentIds,
      limit,
      modelId: model.id,
      slot: model.activeSlot ?? 0,
      searchScope: ctx.searchScope,
      localQueryVector: async (text) => {
        if (model.isLocal?.() === false || ctx.state().closed) return null;
        const vec = await ctx.queryVector(text, "hybrid", true, false);
        return ctx.state().closed ? null : vec;
      },
      searchVectors: (vector, count, scope) => ctx.vectors.search(vector, count, scope),
    });
  };
}
