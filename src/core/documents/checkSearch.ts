/**
 * Check-scoped keyword ranking (#4346): ranks in-scope candidate Documents by rescaling SQLite
 * FTS5's Library-wide `bm25(passages_fts)` from `b = 0.75` to mild Passage length normalization
 * (`CHECK_BM25_B = 0.2`) using `passages_fts_docsize` and `passages_fts_data`, plus FTS5's
 * Document-name BM25, while keeping FTS5's Passage order inside each Document.
 */
import type { Database } from "../storage";
import { bestInOrder } from "./documentOrder";
import { keywordQuery } from "./keywords";
import { DOCUMENT_NAME_WEIGHT } from "./search";
import { documentDataStamp, type PassageCatalog, passageCatalog } from "./searchCatalog";

/** Standard Okapi BM25 term-frequency saturation constant, matching SQLite FTS5. */
export const CHECK_BM25_K1 = 1.2;

/**
 * Mild length normalization for Document ordering (far below FTS5's 0.75 whole-document default,
 * which over-boosts short stubs against fixed-window Passages).
 */
export const CHECK_BM25_B = 0.2;

/** SQLite FTS5's built-in BM25 length-normalization parameter. */
const FTS5_BM25_B = 0.75;

/** Distinct in-scope Documents compared before the Check Document cap is applied. */
export const MAX_CANDIDATE_DOCUMENTS = 30;

/** Top matching Passages kept per candidate Document for scoring. */
export const PASSAGES_PER_CANDIDATE_DOCUMENT = 6;

const avgdlCache = new WeakMap<Database, { stamp: string; avgdl: number }>();

function readFtsVarints(buf: Uint8Array): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < buf.length) {
    let value = 0n;
    for (let k = 0; k < 9 && i < buf.length; k += 1) {
      const byte = buf[i] ?? 0;
      i += 1;
      if (k === 8) {
        value = (value << 8n) | BigInt(byte);
        break;
      }
      value = (value << 7n) | BigInt(byte & 0x7f);
      if ((byte & 0x80) === 0) break;
    }
    out.push(Number(value));
  }
  return out;
}

/** Exact Library-wide average Passage token length stored by FTS5 in `passages_fts_data` row 1. */
function passagesFtsAvgdl(db: Database, stamp: string): number {
  const cached = avgdlCache.get(db);
  if (cached && cached.stamp === stamp) return cached.avgdl;
  let avgdl = 1;
  try {
    const row = db.get<{ block: Uint8Array }>("SELECT block FROM passages_fts_data WHERE id = 1");
    if (row?.block && row.block.length > 0) {
      const [rows = 0, totalTokens = 0] = readFtsVarints(row.block);
      if (rows > 0 && totalTokens > 0) avgdl = totalTokens / rows;
    }
  } catch {
    // Minimal test stubs without shadow tables fall back to unit scaling.
  }
  const value = Math.max(1, avgdl);
  avgdlCache.set(db, { stamp, avgdl: value });
  return value;
}

function passageTokenLengths(db: Database, seqs: readonly number[]): Map<number, number> {
  const dlBySeq = new Map<number, number>();
  if (seqs.length === 0) return dlBySeq;
  try {
    for (const row of db.all<{ id: number; sz: Uint8Array }>(
      "SELECT id, sz FROM passages_fts_docsize WHERE id IN (SELECT value FROM json_each(?))",
      [JSON.stringify(seqs)],
    )) {
      const dl = readFtsVarints(row.sz)[0];
      if (dl !== undefined && dl > 0) dlBySeq.set(row.id, dl);
    }
  } catch {
    // Missing shadow table falls back to avgdl (scale factor 1).
  }
  return dlBySeq;
}

interface CandidateHit {
  seq: number;
  position: number;
  rawScore: number;
  score: number;
}

function isBetterHit(a: CandidateHit, b: CandidateHit): boolean {
  return (
    a.score < b.score ||
    (a.score === b.score &&
      (a.position < b.position || (a.position === b.position && a.seq < b.seq)))
  );
}

function insertBounded(list: CandidateHit[], hit: CandidateHit): void {
  if (list.length < PASSAGES_PER_CANDIDATE_DOCUMENT) {
    list.push(hit);
  } else {
    const tail = list[list.length - 1];
    if (!tail || !isBetterHit(hit, tail)) return;
    list[list.length - 1] = hit;
  }
  for (let i = list.length - 1; i > 0; i -= 1) {
    const cur = list[i];
    const prev = list[i - 1];
    if (!cur || !prev || !isBetterHit(cur, prev)) break;
    list[i - 1] = cur;
    list[i] = prev;
  }
}

function inScopeOwners(cat: PassageCatalog, scopeMask: Uint8Array | null): Int32Array | null {
  if (!cat.hasDuplicates) return null;
  const n = cat.docIds.length;
  const ownerOf = new Int32Array(n);
  const seen = new Map<number, number>();
  for (let d = 0; d < n; d += 1) {
    const usable = (scopeMask === null || scopeMask[d] !== 0) && (cat.firstSeqOfDoc[d] ?? -1) >= 0;
    if (!usable) {
      ownerOf[d] = d;
      continue;
    }
    const canonical = cat.canonicalOfDoc[d] ?? d;
    const existing = seen.get(canonical);
    ownerOf[d] = existing ?? d;
    if (existing === undefined) seen.set(canonical, d);
  }
  return ownerOf;
}

interface GatheredDocument {
  documentId: string;
  nameBonus: number;
  hits: readonly CandidateHit[];
}

function gatherCandidates(
  db: Database,
  match: string,
  cat: PassageCatalog,
  documentIds: readonly string[] | undefined,
): GatheredDocument[] {
  const n = cat.docIds.length;
  let scopeMask: Uint8Array | null = null;
  let scopeOwnerIndices: number[] | null = null;
  if (documentIds !== undefined) {
    scopeMask = new Uint8Array(n);
    for (const id of documentIds) {
      const idx = cat.docIndex.get(id);
      if (idx !== undefined) scopeMask[idx] = 1;
    }
  }
  // Deduplicate identical files within scope so copies do not consume candidate Document slots.
  const ownerOf = inScopeOwners(cat, scopeMask);
  if (scopeMask !== null) {
    scopeOwnerIndices = [];
    for (let d = 0; d < n; d += 1) {
      if (
        scopeMask[d] !== 0 &&
        (!ownerOf || ownerOf[d] === d) &&
        (cat.firstSeqOfDoc[d] ?? -1) >= 0
      ) {
        scopeOwnerIndices.push(d);
      }
    }
    if (scopeOwnerIndices.length === 0) return [];
  }

  const nameScore = new Float64Array(n);
  const nameTouched: number[] = [];
  const onName = (rowid: number, score: number): void => {
    const d = cat.docOfName(rowid);
    if (d < 0 || (scopeMask !== null && scopeMask[d] === 0)) return;
    const owner = ownerOf ? (ownerOf[d] ?? d) : d;
    const weighted = DOCUMENT_NAME_WEIGHT * score;
    const known = nameScore[owner] ?? 0;
    if (known === 0) nameTouched.push(owner);
    if (weighted < known) nameScore[owner] = weighted;
  };

  const bestDocScore = new Float64Array(n);
  const docSeen = new Uint8Array(n);
  const touchedDocs: number[] = [];
  const topByDoc = new Map<number, CandidateHit[]>();
  const record = (owner: number, seq: number, rawScore: number, score: number): void => {
    const hit: CandidateHit = { seq, position: cat.posOf(seq), rawScore, score };
    if (docSeen[owner] === 0) {
      docSeen[owner] = 1;
      bestDocScore[owner] = score;
      touchedDocs.push(owner);
      topByDoc.set(owner, [hit]);
      return;
    }
    if (score < (bestDocScore[owner] ?? 0)) bestDocScore[owner] = score;
    const list = topByDoc.get(owner);
    if (list) insertBounded(list, hit);
  };
  const onPassage = (seq: number, rawScore: number): void => {
    const d = cat.docOf(seq);
    if (d < 0 || (scopeMask !== null && scopeMask[d] === 0)) return;
    if (ownerOf && ownerOf[d] !== d) return;
    record(d, seq, rawScore, rawScore + (nameScore[d] ?? 0));
  };

  const nameSql =
    "SELECT rowid, bm25(document_names_fts) AS score FROM document_names_fts WHERE document_names_fts MATCH ?";
  if (db.eachRow) {
    db.eachRow(nameSql, [match], (row) => onName(Number(row[0]), Number(row[1])));
  } else {
    for (const r of db.all<{ rowid: number; score: number }>(nameSql, [match]))
      onName(r.rowid, r.score);
  }

  // Bound Passage scans by scope for proper subsets up to 75% of the Library so SQLite filters
  // before scoring `bm25(passages_fts)`; near-full scopes skip the JOIN + `json_each` and filter in memory.
  if (scopeOwnerIndices !== null && scopeOwnerIndices.length * 4 <= cat.docsWithPassagesCount * 3) {
    let minSeq = Number.MAX_SAFE_INTEGER;
    let maxSeq = -1;
    const ownerIds: string[] = [];
    for (const d of scopeOwnerIndices) {
      const id = cat.docIds[d];
      if (id !== undefined) ownerIds.push(id);
      const lo = cat.minSeqOfDoc[d] ?? Number.MAX_SAFE_INTEGER;
      const hi = cat.maxSeqOfDoc[d] ?? -1;
      if (lo < minSeq) minSeq = lo;
      if (hi > maxSeq) maxSeq = hi;
    }
    if (maxSeq >= minSeq && ownerIds.length > 0) {
      const scopedSql =
        "SELECT p.seq, bm25(passages_fts) AS score FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid WHERE passages_fts MATCH ?1 AND passages_fts.rowid BETWEEN ?2 AND ?3 AND p.deleted_at IS NULL AND p.document_id IN (SELECT value FROM json_each(?4))";
      const params = [match, minSeq, maxSeq, JSON.stringify(ownerIds)];
      if (db.eachRow) {
        db.eachRow(scopedSql, params, (row) => onPassage(Number(row[0]), Number(row[1])));
      } else {
        for (const r of db.all<{ seq: number; score: number }>(scopedSql, params))
          onPassage(r.seq, r.score);
      }
    }
  } else {
    const passageSql =
      "SELECT rowid AS seq, bm25(passages_fts) AS score FROM passages_fts WHERE passages_fts MATCH ?";
    if (db.eachRow) {
      db.eachRow(passageSql, [match], (row) => onPassage(Number(row[0]), Number(row[1])));
    } else {
      for (const r of db.all<{ seq: number; score: number }>(passageSql, [match]))
        onPassage(r.seq, r.score);
    }
  }

  for (const owner of nameTouched) {
    if (docSeen[owner] !== 0) continue;
    const firstSeq = cat.firstSeqOfDoc[owner] ?? -1;
    if (firstSeq >= 0) record(owner, firstSeq, 0, nameScore[owner] ?? 0);
  }

  const matched = touchedDocs.map((d) => ({
    d,
    documentId: cat.docIds[d] ?? "",
    score: bestDocScore[d] ?? 0,
  }));
  const docs: GatheredDocument[] = [];
  for (const { d, documentId } of bestInOrder(
    db,
    matched,
    MAX_CANDIDATE_DOCUMENTS,
    (a, b) => a.score - b.score,
  )) {
    const hits = topByDoc.get(d);
    if (!hits || hits.length === 0) continue;
    const ns = nameScore[d] ?? 0;
    docs.push({ documentId, nameBonus: ns < 0 ? -ns : 0, hits });
  }
  return docs;
}

/**
 * Ranks live Passages for a Check sentence within `documentIds` (or the whole Library when
 * omitted): orders candidate Documents by FTS5 BM25 rescaled to mild length normalization
 * (`CHECK_BM25_B`) plus Document-name BM25, while keeping FTS5's Passage order inside each
 * Document, returning up to `limit` Passage `seq`s best first.
 */
export function checkKeywordSearch(
  db: Database,
  query: string,
  limit: number,
  documentIds?: readonly string[],
): number[] {
  if (limit <= 0 || (documentIds !== undefined && documentIds.length === 0)) return [];
  const match = keywordQuery(query);
  if (!match) return [];

  const stamp = documentDataStamp(db);
  const cat = passageCatalog(db, stamp);
  const docs = gatherCandidates(db, match, cat, documentIds);
  if (docs.length === 0) return [];

  const avgdl = passagesFtsAvgdl(db, stamp);
  const textSeqs: number[] = [];
  for (const doc of docs) {
    for (const hit of doc.hits) {
      if (hit.rawScore < 0) textSeqs.push(hit.seq);
    }
  }
  const dlBySeq = passageTokenLengths(db, textSeqs);

  const scored: { seq: number; documentId: string; position: number; score: number }[] = [];
  for (const doc of docs) {
    let docTopRescaled = 0;
    let docTopFts = 0;
    for (const hit of doc.hits) {
      const ftsPos = hit.rawScore < 0 ? -hit.rawScore : 0;
      if (ftsPos > docTopFts) docTopFts = ftsPos;
      let textScore = 0;
      if (ftsPos > 0) {
        const dl = dlBySeq.get(hit.seq) ?? avgdl;
        const ratio = dl / avgdl;
        const norm75 = 1 - FTS5_BM25_B + FTS5_BM25_B * ratio;
        const normCheck = 1 - CHECK_BM25_B + CHECK_BM25_B * ratio;
        // Exact for tf = 1; rescaling the summed FTS5 score approximates tf > 1 terms within a few percent.
        textScore = ftsPos * ((1 + CHECK_BM25_K1 * norm75) / (1 + CHECK_BM25_K1 * normCheck));
      }
      const total = textScore + doc.nameBonus;
      if (total > docTopRescaled) docTopRescaled = total;
    }
    if (docTopRescaled <= 0) continue;
    for (const hit of doc.hits) {
      const ftsPos = hit.rawScore < 0 ? -hit.rawScore : 0;
      if (ftsPos <= 0 && doc.nameBonus <= 0) continue;
      scored.push({
        seq: hit.seq,
        documentId: doc.documentId,
        position: hit.position,
        score: docTopRescaled - (docTopFts - ftsPos),
      });
    }
  }
  return bestInOrder(db, scored, limit, (a, b) => b.score - a.score || a.position - b.position).map(
    ({ seq }) => seq,
  );
}
