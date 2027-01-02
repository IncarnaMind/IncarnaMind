import type { Database } from "../storage";
import type { RawPassageText } from "./figurePassage";
import type { PassageCatalog } from "./searchCatalog";

interface ScoredPassage {
  seq: number;
  position: number;
  score: number;
}

const compareScored = (a: ScoredPassage, b: ScoredPassage): number =>
  a.score - b.score || a.position - b.position || a.seq - b.seq;

function insertTop(list: ScoredPassage[], item: ScoredPassage, limit: number): void {
  if (list.length < limit) {
    list.push(item);
  } else {
    const worst = list[limit - 1];
    if (!worst || compareScored(item, worst) >= 0) return;
    list[limit - 1] = item;
  }
  let i = list.length - 1;
  while (i > 0) {
    const cur = list[i];
    const prev = list[i - 1];
    if (!cur || !prev || compareScored(cur, prev) >= 0) break;
    list[i] = prev;
    list[i - 1] = cur;
    i -= 1;
  }
}

const CATALOG_BEST_MAX_TOTAL_PASSAGES = 25_000;
const CATALOG_BEST_MAX_SPAN = 8_000;
const CATALOG_BEST_SPAN_PER_DOC = 1_500;

/**
 * True when a single bounded FTS5 scan over `[minSeq, maxSeq]` is cheaper than per-Document
 * `CROSS JOIN` range scans: compact Libraries or densely clustered Document ranges. Sparse pages
 * across huge Libraries stay on `bestPassagesSql` so intervening Passages are not scanned.
 */
export function shouldUseBestPassagesCatalog(
  cat: PassageCatalog,
  documentIds: readonly string[],
): boolean {
  if (documentIds.length === 0) return false;
  if (cat.totalPassages <= CATALOG_BEST_MAX_TOTAL_PASSAGES) return true;
  let minSeq = Number.MAX_SAFE_INTEGER;
  let maxSeq = -1;
  let count = 0;
  for (const id of documentIds) {
    const d = cat.docIndex.get(id);
    if (d === undefined) continue;
    const lo = cat.minSeqOfDoc[d] ?? Number.MAX_SAFE_INTEGER;
    const hi = cat.maxSeqOfDoc[d] ?? -1;
    if (hi < lo) continue;
    if (lo < minSeq) minSeq = lo;
    if (hi > maxSeq) maxSeq = hi;
    count += 1;
  }
  if (count === 0 || maxSeq < minSeq) return false;
  const span = maxSeq - minSeq + 1;
  return span <= Math.max(CATALOG_BEST_MAX_SPAN, count * CATALOG_BEST_SPAN_PER_DOC);
}

/**
 * Finds up to `fetchLimit` best-scoring Passages per Document in `documentIds` using a single
 * bounded FTS5 scan over `passages_own_fts` filtered against `PassageCatalog`, avoiding the per-Document
 * CROSS JOIN FTS5 scan in `bestPassagesSql`.
 */
export function bestPassagesCatalog(
  db: Database,
  match: string,
  cat: PassageCatalog,
  documentIds: readonly string[],
  fetchLimit: number,
): { best: Map<string, number[]>; preloadedRaw: Map<number, RawPassageText> } {
  const best = new Map<string, number[]>();
  const preloadedRaw = new Map<number, RawPassageText>();
  if (documentIds.length === 0 || fetchLimit < 1 || !db.eachRow) {
    return { best, preloadedRaw };
  }

  const byDocIdx = new Map<number, ScoredPassage[]>();
  let minSeq = Number.MAX_SAFE_INTEGER;
  let maxSeq = -1;
  for (const id of documentIds) {
    const d = cat.docIndex.get(id);
    if (d === undefined || byDocIdx.has(d)) continue;
    const lo = cat.minSeqOfDoc[d] ?? Number.MAX_SAFE_INTEGER;
    const hi = cat.maxSeqOfDoc[d] ?? -1;
    if (hi < lo) continue;
    byDocIdx.set(d, []);
    if (lo < minSeq) minSeq = lo;
    if (hi > maxSeq) maxSeq = hi;
  }
  if (byDocIdx.size === 0 || maxSeq < minSeq) return { best, preloadedRaw };

  db.eachRow(
    "SELECT rowid AS seq, bm25(passages_own_fts) AS score FROM passages_own_fts WHERE passages_own_fts MATCH ?1 AND rowid BETWEEN ?2 AND ?3",
    [match, minSeq, maxSeq],
    (row) => {
      const seq = Number(row[0]);
      const d = cat.docOf(seq);
      if (d < 0) return;
      const list = byDocIdx.get(d);
      if (!list) return;
      insertTop(list, { seq, position: cat.posOf(seq), score: Number(row[1]) }, fetchLimit);
    },
  );

  const winningSeqs: number[] = [];
  const docBySeq = new Map<number, { documentId: string; position: number }>();
  const orderedEntries = [...byDocIdx.entries()]
    .map(([d, list]) => ({ id: cat.docIds[d] ?? "", list }))
    .filter((entry) => entry.id !== "" && entry.list.length > 0)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const { id, list } of orderedEntries) {
    const seqs: number[] = [];
    for (const item of list) {
      seqs.push(item.seq);
      winningSeqs.push(item.seq);
      docBySeq.set(item.seq, { documentId: id, position: item.position });
    }
    best.set(id, seqs);
  }

  if (winningSeqs.length > 0) {
    const textRows = db.all<{ seq: number; text: string }>(
      "SELECT seq, text FROM passages WHERE seq IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL",
      [JSON.stringify(winningSeqs)],
    );
    for (const row of textRows) {
      const meta = docBySeq.get(row.seq);
      if (meta) {
        preloadedRaw.set(row.seq, {
          documentId: meta.documentId,
          position: meta.position,
          text: row.text,
        });
      }
    }
  }

  return { best, preloadedRaw };
}
