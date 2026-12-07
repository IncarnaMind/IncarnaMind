import type { Database } from "../storage";
import type { RankedHit, RankedPage } from "./search";
import type { PassageCatalog } from "./searchCatalog";

/** Libraries above this many searchable Documents use the catalog-backed exact FTS5 ranker (#3989). */
export const CATALOG_RANK_MIN_DOCS = 2500;

const MAX_GENERATION = 0x7fff_fff0;
const PARTIAL_TOP_K_LIMIT = 64;

interface RankScratch {
  bestScore: Float64Array;
  bestSeq: Int32Array;
  bestPos: Int32Array;
  matchedCnt: Int32Array;
  seenMark: Int32Array;
  mark: number;
  scopeMask: Int32Array | null;
  scopeGen: number;
  groupMark: Int32Array | null;
  groupWinner: Int32Array | null;
  groupScore: Float64Array | null;
}

const scratchByCatalog = new WeakMap<PassageCatalog, RankScratch>();

function scratchFor(cat: PassageCatalog): RankScratch {
  const existing = scratchByCatalog.get(cat);
  if (existing) return existing;
  const n = cat.docIds.length;
  const created: RankScratch = {
    bestScore: new Float64Array(n),
    bestSeq: new Int32Array(n),
    bestPos: new Int32Array(n),
    matchedCnt: new Int32Array(n),
    seenMark: new Int32Array(n),
    mark: 0,
    scopeMask: null,
    scopeGen: 0,
    groupMark: null,
    groupWinner: null,
    groupScore: null,
  };
  scratchByCatalog.set(cat, created);
  return created;
}

function nextMark(s: RankScratch): number {
  if (s.mark >= MAX_GENERATION) {
    s.seenMark.fill(0);
    s.groupMark?.fill(0);
    s.mark = 0;
  }
  s.mark += 1;
  return s.mark;
}

function prepareScope(
  s: RankScratch,
  cat: PassageCatalog,
  documentIds: readonly string[],
): { mask: Int32Array; gen: number } {
  if (!s.scopeMask) s.scopeMask = new Int32Array(cat.docIds.length);
  if (s.scopeGen >= MAX_GENERATION) {
    s.scopeMask.fill(0);
    s.scopeGen = 0;
  }
  s.scopeGen += 1;
  const gen = s.scopeGen;
  for (const id of documentIds) {
    const d = cat.docIndex.get(id);
    if (d !== undefined) s.scopeMask[d] = gen;
  }
  return { mask: s.scopeMask, gen };
}

function dedupeCopies(
  s: RankScratch,
  cat: PassageCatalog,
  touched: readonly number[],
  mark: number,
): number[] {
  const n = cat.docIds.length;
  if (!s.groupMark || !s.groupWinner || !s.groupScore) {
    s.groupMark = new Int32Array(n);
    s.groupWinner = new Int32Array(n);
    s.groupScore = new Float64Array(n);
  }
  const { groupMark, groupWinner, groupScore, bestScore } = s;
  const groups: number[] = [];
  for (const d of touched) {
    const g = cat.canonicalOfDoc[d] ?? d;
    const score = bestScore[d] ?? 0;
    if (groupMark[g] !== mark) {
      groupMark[g] = mark;
      groups.push(g);
      groupWinner[g] = d;
      groupScore[g] = score;
    } else {
      if (d < (groupWinner[g] ?? d)) groupWinner[g] = d;
      if (score < (groupScore[g] ?? score)) groupScore[g] = score;
    }
  }
  const canonical: number[] = new Array(groups.length);
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i] ?? 0;
    const w = groupWinner[g] ?? g;
    bestScore[w] = groupScore[g] ?? 0;
    canonical[i] = w;
  }
  return canonical;
}

function bubbleUp(top: number[], start: number, compare: (a: number, b: number) => number): void {
  let j = start;
  while (j > 0) {
    const cur = top[j] ?? 0;
    const prev = top[j - 1] ?? 0;
    if (compare(cur, prev) >= 0) break;
    top[j] = prev;
    top[j - 1] = cur;
    j -= 1;
  }
}

/**
 * Exact `byDocument` keyword page using SQLite FTS5's own `bm25()` scores and `PassageCatalog` in
 * memory (#3989). Avoids per-Passage B-tree joins into `passages`/`documents` and temp B-tree
 * grouping while producing bit-for-bit identical scores, tie-breaks, copy deduplication, and counts.
 */
export function rankedPageCatalog(
  db: Database,
  match: string,
  nameWeight: number,
  cat: PassageCatalog,
  documentIds: readonly string[] | undefined,
  options: {
    offset: number;
    count: number;
    skip?: readonly (string | number)[];
  },
): RankedPage {
  if (documentIds !== undefined && documentIds.length === 0) {
    return { hits: [], results: 0, passages: 0, documents: 0 };
  }
  const s = scratchFor(cat);
  const scope = documentIds !== undefined ? prepareScope(s, cat, documentIds) : null;
  const mark = nextMark(s);
  const { bestScore, bestSeq, bestPos, matchedCnt, seenMark } = s;
  const touched: number[] = [];

  const passageRows = db.all<{ seq: number; score: number }>(
    "SELECT rowid AS seq, bm25(passages_own_fts) AS score FROM passages_own_fts WHERE passages_own_fts MATCH ?1",
    [match],
  );
  for (const row of passageRows) {
    const d = cat.docOf(row.seq);
    if (d < 0) continue;
    if (scope !== null && scope.mask[d] !== scope.gen) continue;
    if (seenMark[d] !== mark) {
      seenMark[d] = mark;
      touched.push(d);
      bestScore[d] = row.score;
      bestSeq[d] = row.seq;
      bestPos[d] = cat.posOf(row.seq);
      matchedCnt[d] = 1;
    } else {
      matchedCnt[d] = (matchedCnt[d] ?? 0) + 1;
      if (row.score < (bestScore[d] ?? Number.POSITIVE_INFINITY)) {
        bestScore[d] = row.score;
        bestSeq[d] = row.seq;
        bestPos[d] = cat.posOf(row.seq);
      }
    }
  }

  const nameRows = db.all<{ rowid: number; score: number }>(
    "SELECT rowid, ?2 * bm25(document_names_fts) AS score FROM document_names_fts WHERE document_names_fts MATCH ?1",
    [match, nameWeight],
  );
  for (const row of nameRows) {
    const d = cat.docOfName(row.rowid);
    if (d < 0) continue;
    if (scope !== null && scope.mask[d] !== scope.gen) continue;
    if (seenMark[d] === mark) {
      bestScore[d] = (bestScore[d] ?? 0) + row.score;
    } else {
      const fs = cat.firstSeqOfDoc[d] ?? -1;
      if (fs >= 0) {
        seenMark[d] = mark;
        touched.push(d);
        bestScore[d] = row.score;
        bestSeq[d] = fs;
        bestPos[d] = cat.posOf(fs);
        matchedCnt[d] = 0;
      }
    }
  }

  if (touched.length === 0) {
    return { hits: [], results: 0, passages: 0, documents: 0 };
  }

  const canonical = cat.hasDuplicates ? dedupeCopies(s, cat, touched, mark) : touched;
  const skipSet =
    options.skip && options.skip.length > 0 ? new Set(options.skip.map((v) => String(v))) : null;
  const documents = canonical.length;
  const offset = Math.max(0, Math.trunc(options.offset));
  const count = Math.max(0, Math.trunc(options.count));
  const wantEnd = count > 0 ? offset + count : 0;

  let passages = 0;
  let results = 0;
  let pageDocs: number[];

  const compare = (a: number, b: number) =>
    (bestScore[a] ?? 0) - (bestScore[b] ?? 0) ||
    (bestPos[a] ?? 0) - (bestPos[b] ?? 0) ||
    (bestSeq[a] ?? 0) - (bestSeq[b] ?? 0);

  if (wantEnd <= 0 || offset >= documents) {
    for (const d of canonical) {
      passages += matchedCnt[d] ?? 0;
      const docId = cat.docIds[d];
      if (!skipSet || (docId !== undefined && !skipSet.has(docId))) results += 1;
    }
    pageDocs = [];
  } else if (wantEnd <= PARTIAL_TOP_K_LIMIT) {
    const top: number[] = [];
    let worstScore = Number.POSITIVE_INFINITY;
    for (const d of canonical) {
      passages += matchedCnt[d] ?? 0;
      const docId = cat.docIds[d];
      if (skipSet && docId !== undefined && skipSet.has(docId)) continue;
      results += 1;
      const score = bestScore[d] ?? 0;
      if (top.length < wantEnd) {
        top.push(d);
        bubbleUp(top, top.length - 1, compare);
        if (top.length === wantEnd) worstScore = bestScore[top[wantEnd - 1] ?? 0] ?? 0;
      } else if (score <= worstScore && compare(d, top[wantEnd - 1] ?? 0) < 0) {
        top[wantEnd - 1] = d;
        bubbleUp(top, wantEnd - 1, compare);
        worstScore = bestScore[top[wantEnd - 1] ?? 0] ?? 0;
      }
    }
    pageDocs = top.slice(offset, wantEnd);
  } else {
    const eligible: number[] = [];
    for (const d of canonical) {
      passages += matchedCnt[d] ?? 0;
      const docId = cat.docIds[d];
      if (skipSet && docId !== undefined && skipSet.has(docId)) continue;
      eligible.push(d);
    }
    results = eligible.length;
    if (offset >= results) {
      pageDocs = [];
    } else {
      eligible.sort(compare);
      pageDocs = eligible.slice(offset, wantEnd);
    }
  }

  const hits: RankedHit[] = [];
  for (const d of pageDocs) {
    const documentId = cat.docIds[d];
    if (documentId === undefined) continue;
    hits.push({
      seq: bestSeq[d] ?? 0,
      documentId,
      matched: matchedCnt[d] ?? 0,
    });
  }

  return { hits, results, passages, documents };
}
