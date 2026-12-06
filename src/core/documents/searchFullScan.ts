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
    const d = catalog.docOfSeq[row.rowid] ?? -1;
    if (d < 0 || (allowed && !allowed[d])) continue;
    docMatched[d] = (docMatched[d] ?? 0) + 1;
    const pos = catalog.posOfSeq[row.rowid] ?? 0;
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
    const d = catalog.docOfNameRow[row.rowid] ?? -1;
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
      canonPos[c] = catalog.posOfSeq[canonSeq[c] ?? 0] ?? 0;
    }
    if (seenCanon[c] === 0) {
      seenCanon[c] = 1;
      matchedCanonicals.push(c);
    }
  }

  let totalPassages = 0;
  let allTermsCount = 0;
  const eligible: number[] = [];
  for (const c of matchedCanonicals) {
    if (canonSeq[c] === -1) {
      const fallback = catalog.firstSeqOfDoc[c] ?? -1;
      if (fallback < 0) continue;
      canonSeq[c] = fallback;
      canonPos[c] = catalog.posOfSeq[fallback] ?? 0;
    }
    totalPassages += canonMatched[c] ?? 0;
    if (unmatched.length === 0 && (termTotal === 1 || (termCount[c] ?? 0) === termTotal)) {
      allTermsCount += 1;
    }
    if (!skipDocs.has(c)) eligible.push(c);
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
    unmatched,
  };
}
