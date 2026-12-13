import type { Database } from "../storage";
import { passageCatalog } from "./searchCatalog";

const SIMPLE_FTS_TERM = /^[a-z0-9\u3400-\u9fff]+$/;
const vocabReady = new WeakMap<Database, boolean>();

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

/**
 * Inverse-frequency specificity for each query term (higher = rarer in the Library) so figure
 * Passage promotion knows which query words of a displaced Passage are most specific (#3989).
 */
export function queryTermSpecificity(
  db: Database,
  terms: readonly string[],
  legacy = false,
  knownStamp?: string,
): Map<string, number> {
  const idf = new Map<string, number>();
  if (terms.length === 0) return idf;
  const pairs = terms.map((term) => ({ term, quoted: `"${term.replaceAll('"', '""')}"` }));
  const total = Math.max(1, passageCatalog(db, knownStamp).totalPassages);
  if (legacy) {
    for (const item of pairs) {
      const pCount = Number(
        db.get<{ c: number | bigint }>(
          "SELECT count(*) AS c FROM passages_fts WHERE passages_fts MATCH ?",
          [item.quoted],
        )?.c ?? 0,
      );
      const nCount = Number(
        db.get<{ c: number | bigint }>(
          "SELECT count(*) AS c FROM document_names_fts WHERE document_names_fts MATCH ?",
          [item.quoted],
        )?.c ?? 0,
      );
      idf.set(item.term, Math.log(1 + (total + 1) / (pCount + nCount + 0.5)));
    }
    return idf;
  }
  const counts = termDocCountsBatch(db, pairs);
  for (const item of pairs) {
    const c = counts.get(item.term);
    const df = c ? c.pCount + c.nCount : 0;
    idf.set(item.term, Math.log(1 + (total + 1) / (df + 0.5)));
  }
  return idf;
}
