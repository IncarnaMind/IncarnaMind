import type { Database } from "../storage";
import type { PassageCatalog } from "./searchCatalog";
import {
  fts5Idf,
  loadOwnTextsBySeq,
  matchingSeqsInRanges,
  prepareScoredTerms,
  scoreOwnTextBm25,
} from "./searchFastBm25";
import { ownAvgDocLength, termDocCountsBatch } from "./searchVocab";

export const IDF_SCALE = 1_000_000;
export const JS_BM25_DOC_LIMIT = 150;

export interface TermStat {
  term: string;
  quoted: string;
  pCount: number;
  nCount: number;
  idf: number;
}

export const quoteFts = (term: string) => `"${term.replaceAll('"', '""')}"`;

export function buildAllowed(
  catalog: PassageCatalog,
  documentIds: readonly string[] | undefined,
): Uint8Array | null {
  if (documentIds === undefined) return null;
  const allowed = new Uint8Array(catalog.docIds.length);
  for (const id of documentIds) {
    const idx = catalog.docIndex.get(id);
    if (idx !== undefined) allowed[idx] = 1;
  }
  return allowed;
}

export function collectTermStats(
  db: Database,
  terms: readonly string[],
  totalPassages: number,
): TermStat[] {
  const denomBase = Math.max(1, totalPassages) + 1;
  const pairs = terms.map((term) => ({ term, quoted: quoteFts(term) }));
  const counts = termDocCountsBatch(db, pairs);
  return pairs.map(({ term, quoted }) => {
    const { pCount, nCount } = counts.get(term) ?? { pCount: 0, nCount: 0 };
    const idf = Math.log(denomBase / (pCount + nCount + 0.5));
    return { term, quoted, pCount, nCount, idf: Math.max(0.01, idf) };
  });
}

export function nameScoresForDocs(
  db: Database,
  catalog: PassageCatalog,
  match: string,
  nameWeight: number,
  targetDocs: readonly number[],
): Map<number, number> {
  const nameScores = new Map<number, number>();
  const docIdList = targetDocs
    .map((d) => catalog.docIds[d])
    .filter((id): id is string => id !== undefined);
  if (docIdList.length === 0) return nameScores;
  for (const row of db.all<{ rowid: number; score: number }>(
    `SELECT rowid, ?2 * bm25(document_names_fts) AS score
     FROM document_names_fts
     WHERE document_names_fts MATCH ?1 AND document_id IN (SELECT value FROM json_each(?3))`,
    [match, nameWeight, JSON.stringify(docIdList)],
  )) {
    const d = catalog.docOfName(row.rowid);
    if (d >= 0) nameScores.set(d, row.score);
  }
  return nameScores;
}

export function scoreCandidatesByDoc(
  db: Database,
  catalog: PassageCatalog,
  stats: readonly TermStat[],
  match: string,
  nameWeight: number,
  candidateCanonicals: readonly number[],
  allowed: Uint8Array | null,
  canonical: Int32Array,
): {
  bestScore: Map<number, number>;
  bestSeq: Map<number, number>;
  bestPos: Map<number, number>;
} {
  const candSet = new Set(candidateCanonicals);
  const targetDocs: number[] = [];
  if (catalog.hasDuplicates) {
    for (let d = 0; d < catalog.docIds.length; d += 1) {
      if (allowed && !allowed[d]) continue;
      if (candSet.has(canonical[d] ?? -1)) targetDocs.push(d);
    }
  } else {
    targetDocs.push(...candidateCanonicals);
  }
  const targetSet = new Set(targetDocs);
  const ranges: { d: string; l: number; h: number }[] = [];
  for (const d of targetDocs) {
    const id = catalog.docIds[d];
    const low = catalog.minSeqOfDoc[d] ?? 2_147_483_647;
    const high = catalog.maxSeqOfDoc[d] ?? -1;
    if (id !== undefined && high >= low) ranges.push({ d: id, l: low, h: high });
  }
  const nameScores = nameScoresForDocs(db, catalog, match, nameWeight, targetDocs);
  const docBestScore = new Map<number, number>();
  const docBestSeq = new Map<number, number>();
  const docBestPos = new Map<number, number>();
  const recordScore = (d: number, seq: number, score: number) => {
    const pos = catalog.posOf(seq);
    const prevScore = docBestScore.get(d);
    const prevPos = docBestPos.get(d) ?? 0;
    const prevSeq = docBestSeq.get(d) ?? 0;
    if (
      prevScore === undefined ||
      score < prevScore ||
      (score === prevScore && (pos < prevPos || (pos === prevPos && seq < prevSeq)))
    ) {
      docBestScore.set(d, score);
      docBestSeq.set(d, seq);
      docBestPos.set(d, pos);
    }
  };

  if (ranges.length > 0) {
    if (ranges.length <= JS_BM25_DOC_LIMIT) {
      const seqs = matchingSeqsInRanges(db, match, ranges);
      const ownTexts = loadOwnTextsBySeq(db, seqs);
      const total = Math.max(1, catalog.totalPassages);
      const scoredTerms = prepareScoredTerms(
        stats.map((s) => ({ term: s.term, idf: fts5Idf(total, s.pCount) })),
      );
      const avgdl = ownAvgDocLength(db, catalog.totalPassages);
      for (const seq of seqs) {
        const d = catalog.docOf(seq);
        if (d < 0) continue;
        const own = ownTexts.get(seq);
        if (own === undefined) continue;
        recordScore(d, seq, scoreOwnTextBm25(own, scoredTerms, avgdl));
      }
    } else {
      for (const row of db.all<{ rowid: number; score: number }>(
        "SELECT rowid, bm25(passages_own_fts) AS score FROM passages_own_fts WHERE passages_own_fts MATCH ?",
        [match],
      )) {
        const d = catalog.docOf(row.rowid);
        if (d < 0 || !targetSet.has(d)) continue;
        recordScore(d, row.rowid, row.score);
      }
    }
  }

  const bestScore = new Map<number, number>();
  const bestSeq = new Map<number, number>();
  const bestPos = new Map<number, number>();
  for (const d of targetDocs) {
    const c = canonical[d] ?? -1;
    if (c < 0) continue;
    const tScore = docBestScore.get(d);
    const nScore = nameScores.get(d);
    if (tScore === undefined && nScore === undefined) continue;
    const combined = (tScore ?? 0) + (nScore ?? 0);
    const seq = tScore !== undefined ? (docBestSeq.get(d) ?? -1) : (catalog.firstSeqOfDoc[d] ?? -1);
    if (seq < 0) continue;
    const pos = catalog.posOf(seq);
    const prev = bestScore.get(c);
    if (prev === undefined || combined < prev) bestScore.set(c, combined);
    if (d === c) {
      bestSeq.set(c, seq);
      bestPos.set(c, pos);
    }
  }
  for (const c of candidateCanonicals) {
    if (bestScore.has(c) && !bestSeq.has(c)) {
      const fallbackSeq = catalog.firstSeqOfDoc[c] ?? -1;
      if (fallbackSeq >= 0) {
        bestSeq.set(c, fallbackSeq);
        bestPos.set(c, catalog.posOf(fallbackSeq));
      }
    }
  }
  return { bestScore, bestSeq, bestPos };
}

/**
 * Exact `passages`, `documents`, `results`, and per-page-Document matched Passage counts.
 * Uses `docOfNameRow` integer lookups and SQLite `count(*)` when unscoped without duplicate files
 * and any query term already matches every Document's name (#3989).
 */
export function countOrMatches(
  db: Database,
  catalog: PassageCatalog,
  stats: readonly TermStat[],
  match: string,
  allowed: Uint8Array | null,
  canonical: Int32Array,
  skipDocs: ReadonlySet<number>,
  pageDocs: readonly number[],
): { passages: number; documents: number; results: number; matchedForPage: Map<number, number> } {
  const matchedForPage = new Map<number, number>();
  if (
    allowed === null &&
    !catalog.hasDuplicates &&
    !catalog.hasNonLiveRows &&
    catalog.docsWithoutPassages.size === 0 &&
    stats.some((s) => s.nCount >= catalog.docsWithPassagesCount)
  ) {
    const passages = Number(
      db.get<{ c: number | bigint }>(
        "SELECT count(*) AS c FROM passages_own_fts WHERE passages_own_fts MATCH ?",
        [match],
      )?.c ?? 0,
    );
    const documents = catalog.docsWithPassagesCount;
    let skippedMatched = 0;
    for (const s of skipDocs) {
      if ((catalog.firstSeqOfDoc[s] ?? -1) >= 0) skippedMatched += 1;
    }
    const ranges: { d: string; l: number; h: number }[] = [];
    for (const c of pageDocs) {
      const id = catalog.docIds[c];
      const low = catalog.minSeqOfDoc[c] ?? 2_147_483_647;
      const high = catalog.maxSeqOfDoc[c] ?? -1;
      if (id !== undefined && high >= low) ranges.push({ d: id, l: low, h: high });
    }
    for (const seq of matchingSeqsInRanges(db, match, ranges)) {
      const d = catalog.docOf(seq);
      if (d >= 0) matchedForPage.set(d, (matchedForPage.get(d) ?? 0) + 1);
    }
    return {
      passages,
      documents,
      results: Math.max(0, documents - skippedMatched),
      matchedForPage,
    };
  }

  const docCount = catalog.docIds.length;
  const pageSet = new Set(pageDocs);
  const seenCanon = new Uint8Array(docCount);
  let documents = 0;
  let results = 0;
  let passages = 0;

  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ?",
    [match],
  )) {
    const d = catalog.docOf(row.rowid);
    if (d < 0 || (allowed && !allowed[d])) continue;
    const c = canonical[d] ?? -1;
    if (c < 0) continue;
    if (d === c) {
      passages += 1;
      if (pageSet.has(c)) matchedForPage.set(c, (matchedForPage.get(c) ?? 0) + 1);
    }
    if (seenCanon[c] === 0) {
      seenCanon[c] = 1;
      documents += 1;
      if (!skipDocs.has(c)) results += 1;
    }
  }
  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ?",
    [match],
  )) {
    const d = catalog.docOfName(row.rowid);
    if (d < 0 || (allowed && !allowed[d])) continue;
    const c = canonical[d] ?? -1;
    if (c < 0 || (catalog.firstSeqOfDoc[c] ?? -1) < 0) continue;
    if (seenCanon[c] === 0) {
      seenCanon[c] = 1;
      documents += 1;
      if (!skipDocs.has(c)) results += 1;
    }
  }
  return { passages, documents, results, matchedForPage };
}

export function scopedCanonicalMap(
  catalog: PassageCatalog,
  allowed: Uint8Array | null,
): Int32Array {
  if (allowed === null || !catalog.hasDuplicates) return catalog.canonicalOfDoc;
  const docCount = catalog.docIds.length;
  const canonical = new Int32Array(docCount).fill(-1);
  const firstByHash = new Map<string, number>();
  for (let i = 0; i < docCount; i += 1) {
    if (!allowed[i]) continue;
    const hash = catalog.contentHashOfDoc[i] ?? null;
    if (hash === null) {
      canonical[i] = i;
      continue;
    }
    const existing = firstByHash.get(hash);
    if (existing === undefined) {
      firstByHash.set(hash, i);
      canonical[i] = i;
    } else {
      canonical[i] = existing;
    }
  }
  return canonical;
}
