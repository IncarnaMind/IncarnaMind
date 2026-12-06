import type { Database } from "../storage";
import { FIGURE_CANDIDATE_POOL, selectBestWithFigures } from "./figurePassage";
import { keywordQuery, keywordTerms, keywordText } from "./keywords";
import { ownTextAfter } from "./ownText";
import { type PassageCatalog, passageCatalog } from "./searchCatalog";
import { ownAvgDocLength, termDocCounts } from "./searchVocab";

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const DIACRITICS = /\p{Diacritic}/gu;

export interface ScoredTerm {
  readonly parts: readonly string[];
  readonly idf: number;
}

const stripDiacritics = (s: string) => s.normalize("NFD").replace(DIACRITICS, "");

/** Exact SQLite FTS5 `bm25()` IDF (`fts5Bm25Function`), clamped positive when `df >= N / 2`. */
export function fts5Idf(totalPassages: number, df: number): number {
  const ratio = (totalPassages - df + 0.5) / (df + 0.5);
  return ratio > 1 ? Math.log(ratio) : 1e-6;
}

export function prepareScoredTerms(terms: readonly { term: string; idf: number }[]): ScoredTerm[] {
  return terms.map(({ term, idf }) => ({
    parts: stripDiacritics(term).split(" ").filter(Boolean),
    idf,
  }));
}

/** Negative BM25 score (more negative = better match), matching SQLite FTS5's sign convention. */
export function scoreOwnTextBm25(
  ownText: string,
  terms: readonly ScoredTerm[],
  avgdl: number,
): number {
  const raw = keywordText(ownText);
  if (raw === "") return 0;
  const tokens = stripDiacritics(raw).split(" ").filter(Boolean);
  const dl = tokens.length;
  if (dl === 0) return 0;
  const counts = new Map<string, number>();
  for (const tok of tokens) counts.set(tok, (counts.get(tok) ?? 0) + 1);
  const lengthNorm = BM25_K1 * (1 - BM25_B + (BM25_B * dl) / Math.max(1, avgdl));
  let score = 0;
  for (const term of terms) {
    let tf = 0;
    if (term.parts.length === 1) {
      tf = counts.get(term.parts[0] ?? "") ?? 0;
    } else if (term.parts.length > 1) {
      const first = term.parts[0];
      const len = term.parts.length;
      for (let i = 0; i <= dl - len; i += 1) {
        if (tokens[i] !== first) continue;
        let ok = true;
        for (let k = 1; k < len; k += 1) {
          if (tokens[i + k] !== term.parts[k]) {
            ok = false;
            break;
          }
        }
        if (ok) tf += 1;
      }
    }
    if (tf > 0) {
      score -= (term.idf * (tf * (BM25_K1 + 1))) / (tf + lengthNorm);
    }
  }
  return score;
}

/** Loads own non-overlapping text for each Passage `seq` in two PK/index lookups. */
export function loadOwnTextsBySeq(db: Database, seqs: readonly number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (seqs.length === 0) return out;
  const rows = db.all<{ seq: number; document_id: string; position: number; text: string }>(
    `SELECT seq, document_id, position, text FROM passages
     WHERE seq IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
    [JSON.stringify(seqs)],
  );
  const prevKeys = rows.filter((row) => row.position > 0);
  const prevText = new Map<string, string>();
  if (prevKeys.length > 0) {
    const prevRows = db.all<{ document_id: string; position: number; text: string }>(
      `WITH want(document_id, position) AS (
         SELECT json_extract(value, '$.d'), json_extract(value, '$.p') FROM json_each(?)
       )
       SELECT p.document_id, p.position, p.text
       FROM want w JOIN passages p
         ON p.document_id = w.document_id AND p.position = w.position AND p.deleted_at IS NULL`,
      [JSON.stringify(prevKeys.map((r) => ({ d: r.document_id, p: r.position - 1 })))],
    );
    for (const r of prevRows) prevText.set(`${r.document_id}:${r.position}`, r.text);
  }
  for (const row of rows) {
    const prev =
      row.position > 0 ? prevText.get(`${row.document_id}:${row.position - 1}`) : undefined;
    out.set(row.seq, ownTextAfter(prev, row.text));
  }
  return out;
}

/**
 * Matching `seq`s in `ranges` without invoking SQLite FTS5's `bm25()` (which recomputes term IDFs
 * on every cursor open across `ranges`, costing ~3 ms per Document at 10,000 Documents, #3989).
 */
export function matchingSeqsInRanges(
  db: Database,
  match: string,
  ranges: readonly { d: string; l: number; h: number }[],
): number[] {
  if (ranges.length === 0) return [];
  return db
    .all<{ seq: number }>(
      `WITH ranges(document_id, low, high) AS MATERIALIZED (
         SELECT json_extract(value, '$.d'), json_extract(value, '$.l'), json_extract(value, '$.h')
         FROM json_each(?2)
       )
       SELECT passages_own_fts.rowid AS seq
       FROM ranges r CROSS JOIN passages_own_fts
       WHERE passages_own_fts MATCH ?1 AND passages_own_fts.rowid BETWEEN r.low AND r.high`,
      [match, JSON.stringify(ranges)],
    )
    .map((row) => row.seq);
}

/**
 * Fast `bestPassagesOf` using `PassageCatalog`, `fts5vocab` IDFs, and JS BM25 over matched
 * Passages (~1.5 ms vs ~26 ms for SQLite FTS5 `ranges CROSS JOIN bm25` at 10,000 Documents),
 * reusing loaded Passage texts for `selectBestWithFigures` (#3989).
 */
export function bestPassagesOfFast(
  db: Database,
  query: string,
  documentIds: readonly string[],
  most: number,
): Map<string, number[]> {
  const best = new Map<string, number[]>();
  const match = keywordQuery(query);
  const terms = keywordTerms(query);
  if (!match || terms.length === 0 || documentIds.length === 0 || most < 1) return best;

  const catalog: PassageCatalog = passageCatalog(db);
  const ranges: { d: string; l: number; h: number }[] = [];
  for (const id of documentIds) {
    const idx = catalog.docIndex.get(id);
    if (idx === undefined) continue;
    const low = catalog.minSeqOfDoc[idx] ?? 2_147_483_647;
    const high = catalog.maxSeqOfDoc[idx] ?? -1;
    if (high >= low) ranges.push({ d: id, l: low, h: high });
  }
  const matchedSeqs = matchingSeqsInRanges(db, match, ranges);
  if (matchedSeqs.length === 0) return best;

  const totalPassages = Math.max(1, catalog.totalPassages);
  const termIdf = new Map<string, number>();
  const scoredTerms = prepareScoredTerms(
    terms.map((term) => {
      const { pCount } = termDocCounts(db, term, `"${term.replaceAll('"', '""')}"`);
      const idf = fts5Idf(totalPassages, pCount);
      termIdf.set(term, idf);
      return { term, idf };
    }),
  );
  const ownTexts = loadOwnTextsBySeq(db, matchedSeqs);
  const avgdl = ownAvgDocLength(db, catalog.totalPassages);
  const byDoc = new Map<string, { seq: number; pos: number; score: number }[]>();
  for (const seq of matchedSeqs) {
    const d = catalog.docOf(seq);
    if (d < 0) continue;
    const docId = catalog.docIds[d];
    if (docId === undefined) continue;
    const own = ownTexts.get(seq);
    if (own === undefined) continue;
    const entry = {
      seq,
      pos: catalog.posOf(seq),
      score: scoreOwnTextBm25(own, scoredTerms, avgdl),
    };
    const list = byDoc.get(docId);
    if (list) list.push(entry);
    else byDoc.set(docId, [entry]);
  }
  const fetchLimit = most >= 2 ? Math.max(most, FIGURE_CANDIDATE_POOL) : most;
  for (const [docId, entries] of byDoc) {
    entries.sort((a, b) => a.score - b.score || a.pos - b.pos || a.seq - b.seq);
    best.set(
      docId,
      entries.slice(0, fetchLimit).map((e) => e.seq),
    );
  }
  return most >= 2 ? selectBestWithFigures(db, query, best, most, ownTexts, termIdf) : best;
}
