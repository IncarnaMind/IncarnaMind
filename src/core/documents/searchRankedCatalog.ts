import type { Database } from "../storage";
import { compareDocuments } from "./documentOrder";
import type { RankedHit, RankedPage } from "./search";
import type { PassageCatalog } from "./searchCatalog";

/** Libraries above this many searchable Documents use the catalog-backed exact FTS5 ranker (#3989). */
export const CATALOG_RANK_MIN_DOCS = 2500;

/** Document scopes at or below this size use exact SQL so tiny scopes avoid scanning all postings (#3989). */
export const CATALOG_RANK_MIN_SCOPE = 50;

const MAX_GENERATION = 0x7fff_fff0;
const PARTIAL_TOP_K_LIMIT = 64;

interface RankScratch {
  bestScore: Float64Array;
  bestSeq: Int32Array;
  bestPos: Int32Array;
  matchedCnt: Int32Array;
  seenMark: Int32Array;
  touched: Int32Array;
  mark: number;
  scopeMask: Int32Array | null;
  scopeGen: number;
  groupMark: Int32Array | null;
  groupWinner: Int32Array | null;
  groupScore: Float64Array | null;
  groups: Int32Array | null;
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
    touched: new Int32Array(n),
    mark: 0,
    scopeMask: null,
    scopeGen: 0,
    groupMark: null,
    groupWinner: null,
    groupScore: null,
    groups: null,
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
  touchedCount: number,
  mark: number,
): { docs: Int32Array; length: number } {
  const n = cat.docIds.length;
  if (!s.groupMark || !s.groupWinner || !s.groupScore || !s.groups) {
    s.groupMark = new Int32Array(n);
    s.groupWinner = new Int32Array(n);
    s.groupScore = new Float64Array(n);
    s.groups = new Int32Array(n);
  }
  const { groupMark, groupWinner, groupScore, groups, bestScore, touched } = s;
  let groupCount = 0;
  for (let i = 0; i < touchedCount; i += 1) {
    const d = touched[i] ?? 0;
    const g = cat.canonicalOfDoc[d] ?? d;
    const score = bestScore[d] ?? 0;
    if (groupMark[g] !== mark) {
      groupMark[g] = mark;
      groups[groupCount] = g;
      groupCount += 1;
      groupWinner[g] = d;
      groupScore[g] = score;
    } else {
      if (d < (groupWinner[g] ?? d)) groupWinner[g] = d;
      if (score < (groupScore[g] ?? score)) groupScore[g] = score;
    }
  }
  for (let i = 0; i < groupCount; i += 1) {
    const g = groups[i] ?? 0;
    const w = groupWinner[g] ?? g;
    bestScore[w] = groupScore[g] ?? 0;
    groups[i] = w;
  }
  return { docs: groups, length: groupCount };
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
 * Exact `byDocument` keyword page using SQLite FTS5's own `bm25()` scores streamed as column tuples
 * (`db.eachRow`) and aggregated against `PassageCatalog` in memory (#3989). Keeps per-query heap
 * bounded without materializing Passage result arrays while producing identical scores, tie-breaks,
 * copy deduplication, and counts as `rankedPageSql`.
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
  const { bestScore, bestSeq, bestPos, matchedCnt, seenMark, touched } = s;
  let touchedCount = 0;

  const onPassage = (seq: number, score: number): void => {
    const d = cat.docOf(seq);
    if (d < 0) return;
    if (scope !== null && scope.mask[d] !== scope.gen) return;
    if (seenMark[d] !== mark) {
      seenMark[d] = mark;
      touched[touchedCount] = d;
      touchedCount += 1;
      bestScore[d] = score;
      bestSeq[d] = seq;
      bestPos[d] = cat.posOf(seq);
      matchedCnt[d] = 1;
    } else {
      matchedCnt[d] = (matchedCnt[d] ?? 0) + 1;
      if (score < (bestScore[d] ?? Number.POSITIVE_INFINITY)) {
        bestScore[d] = score;
        bestSeq[d] = seq;
        bestPos[d] = cat.posOf(seq);
      }
    }
  };

  const onName = (rowid: number, score: number): void => {
    const d = cat.docOfName(rowid);
    if (d < 0) return;
    if (scope !== null && scope.mask[d] !== scope.gen) return;
    if (seenMark[d] === mark) {
      bestScore[d] = (bestScore[d] ?? 0) + score;
    } else {
      const fs = cat.firstSeqOfDoc[d] ?? -1;
      if (fs >= 0) {
        seenMark[d] = mark;
        touched[touchedCount] = d;
        touchedCount += 1;
        bestScore[d] = score;
        bestSeq[d] = fs;
        bestPos[d] = cat.posOf(fs);
        matchedCnt[d] = 0;
      }
    }
  };

  const passageSql =
    "SELECT rowid AS seq, bm25(passages_own_fts) AS score FROM passages_own_fts WHERE passages_own_fts MATCH ?1";
  const nameSql =
    "SELECT rowid, ?2 * bm25(document_names_fts) AS score FROM document_names_fts WHERE document_names_fts MATCH ?1";

  if (db.eachRow) {
    db.eachRow(passageSql, [match], (row) => {
      onPassage(Number(row[0]), Number(row[1]));
    });
    db.eachRow(nameSql, [match, nameWeight], (row) => {
      onName(Number(row[0]), Number(row[1]));
    });
  } else {
    for (const row of db.all<{ seq: number; score: number }>(passageSql, [match])) {
      onPassage(row.seq, row.score);
    }
    for (const row of db.all<{ rowid: number; score: number }>(nameSql, [match, nameWeight])) {
      onName(row.rowid, row.score);
    }
  }

  if (touchedCount === 0) {
    return { hits: [], results: 0, passages: 0, documents: 0 };
  }

  const { docs: canonical, length: documents } = cat.hasDuplicates
    ? dedupeCopies(s, cat, touchedCount, mark)
    : { docs: touched, length: touchedCount };
  const skipSet =
    options.skip && options.skip.length > 0 ? new Set(options.skip.map((v) => String(v))) : null;
  const offset = Math.max(0, Math.trunc(options.offset));
  const count = Math.max(0, Math.trunc(options.count));
  const wantEnd = count > 0 ? offset + count : 0;

  let passages = 0;
  let results = 0;
  let pageDocs: number[];

  const compare = (a: number, b: number) => {
    const rank = (bestScore[a] ?? 0) - (bestScore[b] ?? 0) || (bestPos[a] ?? 0) - (bestPos[b] ?? 0);
    const [first, second] = [cat.documents[a], cat.documents[b]];
    return rank !== 0 || !first || !second ? rank : compareDocuments(first, second);
  };

  if (wantEnd <= 0 || offset >= documents) {
    for (let i = 0; i < documents; i += 1) {
      const d = canonical[i] ?? 0;
      passages += matchedCnt[d] ?? 0;
      const docId = cat.docIds[d];
      if (!skipSet || (docId !== undefined && !skipSet.has(docId))) results += 1;
    }
    pageDocs = [];
  } else if (wantEnd <= PARTIAL_TOP_K_LIMIT) {
    const top: number[] = [];
    let worstScore = Number.POSITIVE_INFINITY;
    for (let i = 0; i < documents; i += 1) {
      const d = canonical[i] ?? 0;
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
    for (let i = 0; i < documents; i += 1) {
      const d = canonical[i] ?? 0;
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
