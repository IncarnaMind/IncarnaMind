import type { Database } from "../storage";
import type { RankedHit, RankedPage } from "./search";
import type { PassageCatalog } from "./searchCatalog";
import {
  countOrMatches,
  IDF_SCALE,
  JS_BM25_DOC_LIMIT,
  nameScoresForDocs,
  scoreCandidatesByDoc,
  type TermStat,
  termHeldInScope,
} from "./searchFastHelpers";

const SELECTIVE_LIMIT = 4_000;
const SELECTIVE_GROWTH_LIMIT = 600;

export function partitionTerms(sorted: readonly TermStat[]): {
  selective: TermStat[];
  common: TermStat[];
} {
  const selective: TermStat[] = [];
  const common: TermStat[] = [];
  if (sorted.length < 2) return { selective, common };
  let est = 0;
  for (const s of sorted) {
    const freq = s.pCount + s.nCount;
    if (
      freq <= SELECTIVE_LIMIT &&
      (selective.length === 0 || est + freq <= SELECTIVE_GROWTH_LIMIT)
    ) {
      selective.push(s);
      est += freq;
    } else {
      common.push(s);
    }
  }
  return { selective, common };
}

export function findCommonFillerDocs(
  db: Database,
  catalog: PassageCatalog,
  terms: readonly TermStat[],
  allowed: Uint8Array | null,
  canonical: Int32Array,
  exclude: ReadonlySet<number>,
  needed: number,
): number[] {
  if (needed <= 0 || terms.length === 0) return [];
  const andMatch = terms.map((s) => s.quoted).join(" AND ");
  const cap = Math.min(25, Math.max(needed * 4, 20));
  const scanLimit = allowed === null ? cap * 8 : cap * 24;
  const found: number[] = [];
  const seen = new Set<number>(exclude);
  const tryAdd = (d: number) => {
    if (d < 0 || (allowed && !allowed[d])) return;
    const c = canonical[d] ?? -1;
    if (c < 0 || seen.has(c) || (catalog.firstSeqOfDoc[c] ?? -1) < 0) return;
    seen.add(c);
    found.push(c);
  };
  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ? LIMIT ?",
    [andMatch, scanLimit],
  )) {
    tryAdd(catalog.docOf(row.rowid));
    if (found.length >= cap) return found;
  }
  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ? LIMIT ?",
    [andMatch, scanLimit],
  )) {
    tryAdd(catalog.docOfName(row.rowid));
    if (found.length >= cap) return found;
  }
  return found;
}

export function scanCommonForCandidates(
  db: Database,
  catalog: PassageCatalog,
  common: readonly TermStat[],
  candList: readonly number[],
  allowed: Uint8Array | null,
  canonical: Int32Array,
  selectiveCount: number,
  markDocTerm: (d: number, termIdx: number, idf: number) => void,
  unmatchedSet: Set<string>,
): number {
  const targetDocs: number[] = [];
  if (catalog.hasDuplicates) {
    const candSet = new Set(candList);
    for (let d = 0; d < catalog.docIds.length; d += 1) {
      if (allowed && !allowed[d]) continue;
      if (candSet.has(canonical[d] ?? -1)) targetDocs.push(d);
    }
  } else {
    targetDocs.push(...candList);
  }
  const candRanges: { d: string; l: number; h: number }[] = [];
  const candDocIds: string[] = [];
  for (const d of targetDocs) {
    const id = catalog.docIds[d];
    if (id === undefined) continue;
    candDocIds.push(id);
    const low = catalog.minSeqOfDoc[d] ?? 2_147_483_647;
    const high = catalog.maxSeqOfDoc[d] ?? -1;
    if (high >= low) candRanges.push({ d: id, l: low, h: high });
  }
  const rangesJson = JSON.stringify(candRanges);
  const idsJson = JSON.stringify(candDocIds);
  let maxCommonIdf = 0;
  for (let j = 0; j < common.length; j += 1) {
    const stat = common[j];
    if (!stat) continue;
    const termIdx = selectiveCount + j;
    maxCommonIdf += stat.idf;
    let matchedAny = false;
    if (stat.pCount > 0 && candRanges.length > 0) {
      for (const row of db.all<{ document_id: string }>(
        `WITH ranges(document_id, low, high) AS MATERIALIZED (
           SELECT json_extract(value, '$.d'), json_extract(value, '$.l'), json_extract(value, '$.h')
           FROM json_each(?2)
         )
         SELECT DISTINCT r.document_id
         FROM ranges r CROSS JOIN passages_own_fts
         WHERE passages_own_fts MATCH ?1 AND passages_own_fts.rowid BETWEEN r.low AND r.high`,
        [stat.quoted, rangesJson],
      )) {
        const d = catalog.docIndex.get(row.document_id);
        if (d !== undefined) {
          matchedAny = true;
          markDocTerm(d, termIdx, stat.idf);
        }
      }
    }
    if (stat.nCount > 0 && candDocIds.length > 0) {
      for (const row of db.all<{ rowid: number }>(
        `SELECT rowid FROM document_names_fts
         WHERE document_names_fts MATCH ?1 AND document_id IN (SELECT value FROM json_each(?2))`,
        [stat.quoted, idsJson],
      )) {
        const d = catalog.docOfName(row.rowid);
        if (d >= 0) {
          matchedAny = true;
          markDocTerm(d, termIdx, stat.idf);
        }
      }
    }
    if (allowed !== null && !matchedAny && !termHeldInScope(db, catalog, stat, allowed)) {
      unmatchedSet.add(stat.term);
    }
  }
  return maxCommonIdf;
}

/**
 * Ranks `toScore` (all docs at or above `cutoffBucket`) and returns the requested page plus each
 * page Document's best Passage `seq`. Large tie buckets (`> JS_BM25_DOC_LIMIT` docs tied at the
 * same coverage bucket, e.g. 300 near-duplicate names) are ordered deterministically by
 * selective-term coverage + name BM25 without triggering a 69k-Passage full scan (#3989).
 */
export function pickPageDocs(
  db: Database,
  catalog: PassageCatalog,
  corpusPresent: readonly TermStat[],
  match: string,
  nameWeight: number,
  toScore: number[],
  cutoffBucket: number,
  coveredIdf: Float64Array,
  selBestSeq: ReadonlyMap<number, number>,
  selBestIdf: ReadonlyMap<number, number>,
  allowed: Uint8Array | null,
  canonical: Int32Array,
  offset: number,
  count: number,
): { pageDocs: number[]; bestSeq: Map<number, number> } {
  const bucketOf = (c: number) => Math.round((coveredIdf[c] ?? 0) * IDF_SCALE);
  if (toScore.length <= JS_BM25_DOC_LIMIT) {
    const { bestScore, bestSeq, bestPos } = scoreCandidatesByDoc(
      db,
      catalog,
      corpusPresent,
      match,
      nameWeight,
      toScore,
      allowed,
      canonical,
    );
    toScore.sort(
      (a, b) =>
        bucketOf(b) - bucketOf(a) ||
        (bestScore.get(a) ?? 0) - (bestScore.get(b) ?? 0) ||
        (bestPos.get(a) ?? 0) - (bestPos.get(b) ?? 0) ||
        (bestSeq.get(a) ?? 0) - (bestSeq.get(b) ?? 0),
    );
    return { pageDocs: toScore.slice(offset, offset + count), bestSeq };
  }

  const above = toScore.filter((c) => bucketOf(c) > cutoffBucket);
  const atCutoff = toScore.filter((c) => bucketOf(c) === cutoffBucket);
  const bestSeq = new Map<number, number>();
  if (above.length > 0 && above.length <= JS_BM25_DOC_LIMIT) {
    const scored = scoreCandidatesByDoc(
      db,
      catalog,
      corpusPresent,
      match,
      nameWeight,
      above,
      allowed,
      canonical,
    );
    above.sort(
      (a, b) =>
        bucketOf(b) - bucketOf(a) ||
        (scored.bestScore.get(a) ?? 0) - (scored.bestScore.get(b) ?? 0) ||
        (scored.bestPos.get(a) ?? 0) - (scored.bestPos.get(b) ?? 0) ||
        (scored.bestSeq.get(a) ?? 0) - (scored.bestSeq.get(b) ?? 0),
    );
    for (const [c, seq] of scored.bestSeq) bestSeq.set(c, seq);
  }
  const rankLarge = (list: number[]) => {
    const names = nameScoresForDocs(db, catalog, match, nameWeight, list);
    list.sort((a, b) => {
      const bDiff = bucketOf(b) - bucketOf(a);
      if (bDiff !== 0) return bDiff;
      const selDiff =
        Math.round((selBestIdf.get(b) ?? 0) * IDF_SCALE) -
        Math.round((selBestIdf.get(a) ?? 0) * IDF_SCALE);
      if (selDiff !== 0) return selDiff;
      const nDiff = (names.get(a) ?? 0) - (names.get(b) ?? 0);
      if (nDiff !== 0) return nDiff;
      const seqA = selBestSeq.get(a) ?? catalog.firstSeqOfDoc[a] ?? 0;
      const seqB = selBestSeq.get(b) ?? catalog.firstSeqOfDoc[b] ?? 0;
      return catalog.posOf(seqA) - catalog.posOf(seqB) || seqA - seqB;
    });
  };
  if (above.length > JS_BM25_DOC_LIMIT) rankLarge(above);
  rankLarge(atCutoff);
  const ordered = [...above, ...atCutoff];
  const pageDocs = ordered.slice(offset, offset + count);
  const needSeq = pageDocs.filter((c) => !bestSeq.has(c));
  if (needSeq.length > 0) {
    const pageScored = scoreCandidatesByDoc(
      db,
      catalog,
      corpusPresent,
      match,
      nameWeight,
      needSeq,
      allowed,
      canonical,
    );
    for (const [c, seq] of pageScored.bestSeq) bestSeq.set(c, seq);
  }
  return { pageDocs, bestSeq };
}

export function buildSelectivePage(input: {
  db: Database;
  catalog: PassageCatalog;
  corpusPresent: readonly TermStat[];
  match: string;
  allowed: Uint8Array | null;
  canonical: Int32Array;
  skipDocs: ReadonlySet<number>;
  pageDocs: readonly number[];
  bestSeq: ReadonlyMap<number, number>;
  allTermsCount: number;
  remainingAllTerms: number;
  unmatched: string[];
}): RankedPage {
  const { passages, documents, results, matchedForPage } = countOrMatches(
    input.db,
    input.catalog,
    input.corpusPresent,
    input.match,
    input.allowed,
    input.canonical,
    input.skipDocs,
    input.pageDocs,
  );
  const hits: RankedHit[] = input.pageDocs.flatMap((c) => {
    const seq = input.bestSeq.get(c);
    const id = input.catalog.docIds[c];
    return seq !== undefined && id !== undefined
      ? [{ seq, documentId: id, matched: matchedForPage.get(c) ?? 0 }]
      : [];
  });
  return {
    hits,
    results,
    passages,
    documents,
    allTermsCount: input.allTermsCount,
    remainingAllTerms: input.remainingAllTerms,
    unmatched: input.unmatched,
  };
}
