import type { Database } from "../storage";
import { documentDataStamp } from "./searchCatalog";

const SIMPLE_FTS_TERM = /^[a-z0-9\u3400-\u9fff]+$/;
const vocabReady = new WeakMap<Database, boolean>();
const avgdlCache = new WeakMap<Database, { stamp: string; avgdl: number }>();

function ensureVocabTables(db: Database): boolean {
  const known = vocabReady.get(db);
  if (known !== undefined) return known;
  try {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS temp._own_vocab USING fts5vocab(main, passages_own_fts, row);
       CREATE VIRTUAL TABLE IF NOT EXISTS temp._names_vocab USING fts5vocab(main, document_names_fts, col);`,
    );
    vocabReady.set(db, true);
    return true;
  } catch {
    vocabReady.set(db, false);
    return false;
  }
}

/** Exact average Passage token length in `passages_own_fts`, cached by `documentDataStamp`. */
export function ownAvgDocLength(db: Database, totalPassages: number): number {
  if (totalPassages <= 0) return 120;
  const stamp = documentDataStamp(db);
  const cached = avgdlCache.get(db);
  if (cached && cached.stamp === stamp) return cached.avgdl;
  let avgdl = 120;
  if (ensureVocabTables(db)) {
    const totalTokens = Number(
      db.get<{ s: number | bigint | null }>("SELECT sum(cnt) AS s FROM temp._own_vocab")?.s ?? 0,
    );
    if (totalTokens > 0) avgdl = totalTokens / totalPassages;
  }
  avgdlCache.set(db, { stamp, avgdl });
  return avgdl;
}

/**
 * Exact matching row counts in `passages_own_fts` and `document_names_fts` for every term in
 * `terms`, using two batched `fts5vocab` queries for simple tokens and FTS5 `count(*)` for phrases.
 */
export function termDocCountsBatch(
  db: Database,
  terms: readonly { term: string; quoted: string }[],
  onlyNamesForZeroPassages = false,
): Map<string, { pCount: number; nCount: number }> {
  const out = new Map<string, { pCount: number; nCount: number }>();
  if (terms.length === 0) return out;
  const canVocab = ensureVocabTables(db);
  const simple: string[] = [];
  const complex: { term: string; quoted: string }[] = [];
  for (const item of terms) {
    if (canVocab && SIMPLE_FTS_TERM.test(item.term)) simple.push(item.term);
    else complex.push(item);
  }
  if (simple.length > 0) {
    for (const t of simple) out.set(t, { pCount: 0, nCount: 0 });
    for (const row of db.all<{ term: string; doc: number | bigint }>(
      "SELECT term, doc FROM temp._own_vocab WHERE term IN (SELECT value FROM json_each(?))",
      [JSON.stringify(simple)],
    )) {
      const entry = out.get(row.term);
      if (entry) entry.pCount = Number(row.doc);
    }
    const needNames = onlyNamesForZeroPassages
      ? simple.filter((t) => (out.get(t)?.pCount ?? 0) === 0)
      : simple;
    if (needNames.length > 0) {
      for (const row of db.all<{ term: string; doc: number | bigint }>(
        "SELECT term, doc FROM temp._names_vocab WHERE col = 'text' AND term IN (SELECT value FROM json_each(?))",
        [JSON.stringify(needNames)],
      )) {
        const entry = out.get(row.term);
        if (entry) entry.nCount = Number(row.doc);
      }
    }
  }
  for (const item of complex) {
    const pCount = Number(
      db.get<{ c: number | bigint }>(
        "SELECT count(*) AS c FROM passages_own_fts WHERE passages_own_fts MATCH ?",
        [item.quoted],
      )?.c ?? 0,
    );
    const nCount =
      onlyNamesForZeroPassages && pCount > 0
        ? 0
        : Number(
            db.get<{ c: number | bigint }>(
              "SELECT count(*) AS c FROM document_names_fts WHERE document_names_fts MATCH ?",
              [item.quoted],
            )?.c ?? 0,
          );
    out.set(item.term, { pCount, nCount });
  }
  return out;
}

export function termDocCounts(
  db: Database,
  term: string,
  quoted: string,
): { pCount: number; nCount: number } {
  return termDocCountsBatch(db, [{ term, quoted }]).get(term) ?? { pCount: 0, nCount: 0 };
}
