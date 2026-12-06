import type { Database } from "../storage";
import type { RankedHit, RankedPage } from "./search";
import type { PassageCatalog } from "./searchCatalog";
import { IDF_SCALE } from "./searchFastHelpers";

export interface FullScanInput {
  readonly db: Database;
  readonly catalog: PassageCatalog;
  readonly match: string;
  readonly nameWeight: number;
  readonly allowed: Uint8Array | null;
  readonly canonical: Int32Array;
  readonly skipDocs: ReadonlySet<number>;
  readonly coveredIdf: Float64Array;
  readonly termCount: Uint16Array;
  readonly useCoverage: boolean;
  readonly termTotal: number;
  readonly unmatched: string[];
  readonly offset: number;
  readonly count: number;
}

/**
 * Full single-pass `passages_own_fts` + `document_names_fts` scan when no selective terms prune
 * the candidate set, still ranking by distinct-term coverage (`coveredIdf`) before BM25 (#3989).
 */
export function rankedPageFullScan(input: FullScanInput): RankedPage {
  const {
    db,
    catalog,
    match,
    nameWeight,
    allowed,
    canonical,
    skipDocs,
    coveredIdf,
    termCount,
    useCoverage,
    termTotal,
    unmatched,
    offset,
    count,
  } = input;
  const docCount = catalog.docIds.length;
  const docMatched = new Int32Array(docCount);
  const docMinScore = new Float64Array(docCount).fill(Number.POSITIVE_INFINITY);
  const docBestSeq = new Int32Array(docCount).fill(-1);
  const docBestPos = new Int32Array(docCount).fill(2_147_483_647);

  for (const row of db.all<{ rowid: number; score: number }>(
    "SELECT rowid, bm25(passages_own_fts) AS score FROM passages_own_fts WHERE passages_own_fts MATCH ?",
    [match],
  )) {
    const d = catalog.docOf(row.rowid);
    if (d < 0 || (allowed && !allowed[d])) continue;
    docMatched[d] = (docMatched[d] ?? 0) + 1;
    const pos = catalog.posOf(row.rowid);
    const prev = docMinScore[d] ?? Number.POSITIVE_INFINITY;
    if (
      row.score < prev ||
      (row.score === prev &&
        (pos < (docBestPos[d] ?? 2_147_483_647) ||
          (pos === (docBestPos[d] ?? 0) && row.rowid < (docBestSeq[d] ?? 0))))
    ) {
      docMinScore[d] = row.score;
      docBestSeq[d] = row.rowid;
      docBestPos[d] = pos;
    }
  }

  const nameScoreByDoc = new Map<number, number>();
  for (const row of db.all<{ rowid: number; score: number }>(
    "SELECT rowid, ?2 * bm25(document_names_fts) AS score FROM document_names_fts WHERE document_names_fts MATCH ?1",
    [match, nameWeight],
  )) {
    const d = catalog.docOfName(row.rowid);
    if (d < 0 || (allowed && !allowed[d])) continue;
    nameScoreByDoc.set(d, row.score);
  }

  const canonScore = new Float64Array(docCount).fill(Number.POSITIVE_INFINITY);
  const canonMatched = new Int32Array(docCount);
  const canonSeq = new Int32Array(docCount).fill(-1);
  const canonPos = new Int32Array(docCount);
  const matchedCanonicals: number[] = [];
  const seenCanon = new Uint8Array(docCount);

  for (let d = 0; d < docCount; d += 1) {
    const m = docMatched[d] ?? 0;
    const nScore = nameScoreByDoc.get(d);
    if (m === 0 && nScore === undefined) continue;
    if (m === 0 && (catalog.firstSeqOfDoc[d] ?? -1) < 0) continue;
    const c = canonical[d] ?? -1;
    if (c < 0) continue;
    const combined = (m > 0 ? (docMinScore[d] ?? 0) : 0) + (nScore ?? 0);
    if (combined < (canonScore[c] ?? Number.POSITIVE_INFINITY)) canonScore[c] = combined;
    if (d === c) {
      canonMatched[c] = m;
      canonSeq[c] = m > 0 ? (docBestSeq[d] ?? -1) : (catalog.firstSeqOfDoc[d] ?? -1);
      canonPos[c] = catalog.posOf(canonSeq[c] ?? 0);
    }
    if (seenCanon[c] === 0) {
      seenCanon[c] = 1;
      matchedCanonicals.push(c);
    }
  }

  let totalPassages = 0;
  let allTermsCount = 0;
  let remainingAllTerms = 0;
  const eligible: number[] = [];
  for (const c of matchedCanonicals) {
    if (canonSeq[c] === -1) {
      const fallback = catalog.firstSeqOfDoc[c] ?? -1;
      if (fallback < 0) continue;
      canonSeq[c] = fallback;
      canonPos[c] = catalog.posOf(fallback);
    }
    totalPassages += canonMatched[c] ?? 0;
    const isFull = unmatched.length === 0 && (termTotal === 1 || (termCount[c] ?? 0) === termTotal);
    if (isFull) allTermsCount += 1;
    if (!skipDocs.has(c)) {
      eligible.push(c);
      if (isFull) remainingAllTerms += 1;
    }
  }

  eligible.sort(
    (a, b) =>
      (useCoverage
        ? Math.round((coveredIdf[b] ?? 0) * IDF_SCALE) -
          Math.round((coveredIdf[a] ?? 0) * IDF_SCALE)
        : 0) ||
      (canonScore[a] ?? 0) - (canonScore[b] ?? 0) ||
      (canonPos[a] ?? 0) - (canonPos[b] ?? 0) ||
      (canonSeq[a] ?? 0) - (canonSeq[b] ?? 0),
  );

  const hits: RankedHit[] = eligible.slice(offset, offset + count).flatMap((c) => {
    const id = catalog.docIds[c];
    const seq = canonSeq[c] ?? -1;
    if (id === undefined || seq < 0) return [];
    return [{ seq, documentId: id, matched: canonMatched[c] ?? 0 }];
  });

  return {
    hits,
    results: eligible.length,
    passages: totalPassages,
    documents: matchedCanonicals.length,
    allTermsCount,
    remainingAllTerms,
    unmatched,
  };
}

/**
 * Canonical copy index for each live Document within `allowed` (or unscoped when `allowed` is
 * null). When two copies share a `content_hash`, the first allowed copy in `catalog.docIds` order
 * (available first, then earliest created) wins, matching `distinctPassages`.
 */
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

/** Folds per-copy coverage into canonical groups by max (never merging two copies' names). */
export function foldDuplicateCoverage(
  catalog: PassageCatalog,
  allowed: Uint8Array | null,
  canonical: Int32Array,
  coveredIdf: Float64Array,
  termCount: Uint16Array,
): { cov: Float64Array; cnt: Uint16Array } {
  if (!catalog.hasDuplicates) return { cov: coveredIdf, cnt: termCount };
  const docCount = catalog.docIds.length;
  const cov = new Float64Array(docCount);
  const cnt = new Uint16Array(docCount);
  for (let d = 0; d < docCount; d += 1) {
    if (allowed && !allowed[d]) continue;
    const c = canonical[d] ?? -1;
    if (c < 0) continue;
    if ((coveredIdf[d] ?? 0) > (cov[c] ?? 0)) cov[c] = coveredIdf[d] ?? 0;
    if ((termCount[d] ?? 0) > (cnt[c] ?? 0)) cnt[c] = termCount[d] ?? 0;
  }
  return { cov, cnt };
}

/** Tracks per-Document distinct query term coverage (IDF sum + distinct term count) without double-counting. */
export function createTermCoverage(docCount: number) {
  const coveredIdf = new Float64Array(docCount);
  const termCount = new Uint16Array(docCount);
  const termMask = new Uint32Array(docCount);
  const extraTerms = new Map<number, Set<number>>();
  const markDocTerm = (d: number, termIdx: number, idf: number) => {
    if (termIdx < 30) {
      const bit = 1 << termIdx;
      if (((termMask[d] ?? 0) & bit) !== 0) return;
      termMask[d] = (termMask[d] ?? 0) | bit;
    } else {
      const set = extraTerms.get(d) ?? new Set<number>();
      if (set.has(termIdx)) return;
      set.add(termIdx);
      extraTerms.set(d, set);
    }
    coveredIdf[d] = (coveredIdf[d] ?? 0) + idf;
    termCount[d] = (termCount[d] ?? 0) + 1;
  };
  return { coveredIdf, termCount, markDocTerm };
}
