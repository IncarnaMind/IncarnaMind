/**
 * Searching Passages (ADR-0009). Keyword search runs FTS5 over each Passage's
 * segmented words (see ./keywords), with its Document's name match added from
 * an index of the names, one row a Document (#2042); vector search scans the
 * in-memory vectors (see ./vectors); hybrid search fuses the two by reciprocal
 * rank fusion, counting a Passage with no vector by its keyword rank for both.
 * While embeddings are off (the default), hybrid search is keyword search. The
 * search Tool (#30) and Search scopes (#36) build on these.
 */
import { rawForms } from "../../shared/text";
import type { DocumentKind, DocumentTextMatch, PassageSearchResult } from "../api";
import type { Database } from "../storage";
import { excerptOf, searchTerms, termQuery } from "../wordSearch";
import { keywordQuery, keywordTerms } from "./keywords";
import { OWN_INDEX_CURRENT_SINCE } from "./processing";

/** Reciprocal rank fusion's k: a Passage at rank r (from 1) in a list scores 1 / (k + r). */
export const RRF_K = 60;

/** How many results each list hands to a hybrid search. */
export const HYBRID_CANDIDATES = 50;

/** SQL that limits a query to some Documents, if `documentIds` is given. */
const scopeClause = (documentIds: readonly string[] | undefined) =>
  documentIds ? "AND p.document_id IN (SELECT value FROM json_each(?))" : "";

const scopeParams = (documentIds: readonly string[] | undefined) =>
  documentIds ? [JSON.stringify(documentIds)] : [];

/**
 * What a Document's name match adds to each of its Passages' keyword scores:
 * one weight, on the name's own BM25, whose document frequency counts
 * Documents (#2042). Tuned on the retrieval evaluation's gating set and the
 * hard tier together: high enough that a query naming a Document still finds
 * its Passages, low enough that a generic name word (report, annual) doesn't
 * lift that Document's Passages above the ones that say what was asked.
 */
export const DOCUMENT_NAME_WEIGHT = 1;

/**
 * The `seq`s of the live Passages that best match the query's words, best
 * first: those whose own words match, each scored by them and by its
 * Document's name, then those of a Document whose name matches, which their
 * Document's name alone finds. The name is scored apart, from its own index,
 * where a word of it counts its Document once: in every Passage's row a word
 * of a long Document's name counted once a Passage, and its document
 * frequency grew with the Document's length (#2042).
 */
export function keywordSearch(
  db: Database,
  query: string,
  limit: number,
  documentIds?: readonly string[],
): number[] {
  const match = keywordQuery(query);
  if (!match) return [];
  // One query over the names, which holds one row a Document, then a lookup a Passage:
  // joining the index once a Passage made every search pay for the name's statistics
  // once a Passage, which is the cost this design removes (#2042).
  const nameScores = new Map(
    db
      .all<{ documentId: string; score: number }>(
        `SELECT document_id AS documentId, bm25(document_names_fts) AS score
         FROM document_names_fts WHERE document_names_fts MATCH ?`,
        [match],
      )
      .map((row) => [row.documentId, row.score]),
  );
  const nameScore = (documentId: string) =>
    DOCUMENT_NAME_WEIGHT * (nameScores.get(documentId) ?? 0);
  // A Passage's best score: the fewer, the better, as bm25() gives it.
  const best = new Map<number, { position: number; score: number }>();
  const add = (seq: number, position: number, score: number) => {
    const known = best.get(seq);
    if (!known || score < known.score) best.set(seq, { position, score });
  };
  for (const row of db.all<{ seq: number; documentId: string; position: number; score: number }>(
    `SELECT p.seq, p.document_id AS documentId, p.position, bm25(passages_fts) AS score
     FROM passages_fts
     JOIN passages p ON p.seq = passages_fts.rowid
     JOIN documents d ON d.id = p.document_id
     WHERE passages_fts MATCH ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL
       ${scopeClause(documentIds)}`,
    [match, ...scopeParams(documentIds)],
  )) {
    add(row.seq, row.position, row.score + nameScore(row.documentId));
  }
  if (nameScores.size > 0) {
    for (const row of db.all<{ seq: number; documentId: string; position: number }>(
      `SELECT p.seq, p.document_id AS documentId, p.position
       FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE p.document_id IN (SELECT value FROM json_each(?))
         AND p.deleted_at IS NULL AND d.deleted_at IS NULL
         ${scopeClause(documentIds)}`,
      [JSON.stringify([...nameScores.keys()]), ...scopeParams(documentIds)],
    )) {
      add(row.seq, row.position, nameScore(row.documentId));
    }
  }
  return [...best.entries()]
    .sort((a, b) => a[1].score - b[1].score || a[1].position - b[1].position || a[0] - b[0])
    .slice(0, limit)
    .map(([seq]) => seq);
}

/** A result of `rankedPage`: a Passage, and how many of its Document's Passages matched. */
export interface RankedHit {
  /** Its text holds a word of the query, unless only its Document's name does (`matched` 0). */
  seq: number;
  documentId: string;
  /** Its Document's Passages whose text holds a word of the query; 0 when only its name does. */
  matched: number;
}

export interface RankedPage {
  hits: RankedHit[];
  /** How many results all the pages hold, those skipped left out. */
  results: number;
  /** The Passages whose text holds a word of the query, a copy of one file counted once. */
  passages: number;
  /** The Documents whose text or name holds one, a copy of one file counted once. */
  documents: number;
}

/** Whether any live Document still waits for `upgradeKeywordIndex` to populate `passages_own_fts`. */
const hasLegacyOwn = (db: Database): boolean =>
  db.get(`SELECT 1 FROM documents WHERE deleted_at IS NULL AND keywords_version < ? LIMIT 1`, [
    BigInt(OWN_INDEX_CURRENT_SINCE),
  ]) !== undefined;

/**
 * One page of keyword search, ranked as `keywordSearch` ranks but in SQL, which neither loads nor
 * sorts every matching Passage (#3989): each Passage scored by its own non-overlapping words
 * (`passages_own_fts`, falling back to `passages_fts` for Documents not yet upgraded) and its
 * Document's name, a Document whose name alone matches found by its first Passage. `byDocument`:
 * each Document once, by its best Passage, so a page reaches as many Documents as it has results;
 * else every matching Passage. Copies of one file are one Document, ranked by the best of them and
 * shown as the copy `distinctPassages` keeps. `skip` leaves out these Documents (`byDocument`) or
 * Passages from the pages, but not from the counts. The order never depends on the page, so
 * paging neither repeats nor drops one.
 */
export function rankedPage(
  db: Database,
  query: string,
  documentIds: readonly string[] | undefined,
  options: {
    byDocument: boolean;
    offset: number;
    count: number;
    skip?: readonly (string | number)[];
  },
): RankedPage {
  const match = keywordQuery(query);
  if (!match) return { hits: [], results: 0, passages: 0, documents: 0 };
  const legacy = hasLegacyOwn(db);
  // ?1 the query, ?2 the name's weight, ?3 the scope, ?4 what to skip, ?5 the offset, ?6 the count, ?7 own-index version.
  const scoped = (column: string) =>
    documentIds ? `AND ${column} IN (SELECT value FROM json_each(?3))` : "";
  const textsCte = legacy
    ? `texts AS (
         SELECT p.seq, p.document_id, p.position, bm25(passages_own_fts) AS score
         FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
         JOIN documents d ON d.id = p.document_id
         WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL
           AND d.keywords_version >= ?7 ${scoped("p.document_id")}
         UNION ALL
         SELECT p.seq, p.document_id, p.position, bm25(passages_fts) AS score
         FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
         JOIN documents d ON d.id = p.document_id
         WHERE passages_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL
           AND d.keywords_version < ?7 ${scoped("p.document_id")}
       )`
    : `texts AS (
         SELECT p.seq, p.document_id, p.position, bm25(passages_own_fts) AS score
         FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
         WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL ${scoped("p.document_id")}
       )`;
  // For `byDocument`, group matching Passages by Document before joining `names` and unioning
  // name-only Documents: avoids materialising every matching Passage row with a temp B-tree (#3989).
  const bestAndResults = options.byDocument
    ? `scored AS MATERIALIZED (
         SELECT seq, document_id, position, score FROM texts
       ),
       text_best AS MATERIALIZED (
         SELECT document_id, min(score) AS score, seq, position, count(*) AS matched
         FROM scored GROUP BY document_id
       ),
       best AS (
         SELECT t.document_id, t.score + coalesce(n.score, 0) AS score, t.seq, t.position, t.matched
         FROM text_best t LEFT JOIN names n ON n.document_id = t.document_id
         UNION ALL
         SELECT n.document_id, n.score, p.seq, p.position, 0 AS matched
         FROM names n JOIN passages p ON p.seq = (
           SELECT seq FROM passages
           WHERE document_id = n.document_id AND deleted_at IS NULL ORDER BY position LIMIT 1
         )
         WHERE n.document_id NOT IN (SELECT document_id FROM text_best)
       ),
       docs AS MATERIALIZED (
         SELECT * FROM (
           SELECT b.seq, b.document_id, b.matched, b.position,
             min(b.score) OVER (PARTITION BY coalesce(d.content_hash, d.id)) AS score,
             row_number() OVER (
               PARTITION BY coalesce(d.content_hash, d.id)
               ORDER BY d.file_status <> 'available', d.created_at, d.rowid
             ) AS copy
           FROM best b JOIN documents d ON d.id = b.document_id WHERE d.deleted_at IS NULL
         ) WHERE copy = 1
       ),
       results AS (
         SELECT seq, document_id, matched, score, position FROM docs
         WHERE document_id NOT IN (SELECT value FROM json_each(?4))
       )`
    : `hits AS (
         SELECT t.seq, t.document_id, t.position, t.score + coalesce(n.score, 0) AS score, 1 AS text
         FROM texts t LEFT JOIN names n ON n.document_id = t.document_id
         UNION ALL
         SELECT p.seq, n.document_id, p.position, n.score, 0
         FROM names n JOIN passages p ON p.seq = (
           SELECT seq FROM passages
           WHERE document_id = n.document_id AND deleted_at IS NULL ORDER BY position LIMIT 1
         )
       ),
       best AS (
         SELECT document_id, min(score) AS score, seq, position, sum(text) AS matched
         FROM hits GROUP BY document_id
       ),
       docs AS MATERIALIZED (
         SELECT * FROM (
           SELECT b.seq, b.document_id, b.matched, b.position,
             min(b.score) OVER (PARTITION BY coalesce(d.content_hash, d.id)) AS score,
             row_number() OVER (
               PARTITION BY coalesce(d.content_hash, d.id)
               ORDER BY d.file_status <> 'available', d.created_at, d.rowid
             ) AS copy
           FROM best b JOIN documents d ON d.id = b.document_id WHERE d.deleted_at IS NULL
         ) WHERE copy = 1
       ),
       results AS (
         SELECT h.seq, h.document_id, d.matched, h.score, h.position
         FROM hits h JOIN docs d USING (document_id)
         WHERE (h.text = 1 OR d.matched = 0)
           AND h.seq NOT IN (SELECT value FROM json_each(?4))
       )`;
  const params = [
    match,
    DOCUMENT_NAME_WEIGHT,
    JSON.stringify(documentIds ?? []),
    JSON.stringify(options.skip ?? []),
    options.offset,
    options.count,
    ...(legacy ? [BigInt(OWN_INDEX_CURRENT_SINCE)] : []),
  ];
  const rows = db.all<{
    passages: number | null;
    documents: number;
    results: number;
    seq: number | null;
    documentId: string | null;
    matched: number | null;
  }>(
    `WITH
     names AS MATERIALIZED (
       SELECT document_id, ?2 * bm25(document_names_fts) AS score
       FROM document_names_fts WHERE document_names_fts MATCH ?1 ${scoped("document_id")}
     ),
     ${textsCte},
     ${bestAndResults},
     page AS (
       SELECT seq, document_id, matched FROM results
       ORDER BY score, position, seq LIMIT ?6 OFFSET ?5
     )
     SELECT t.passages, t.documents, (SELECT count(*) FROM results) AS results,
       page.seq, page.document_id AS documentId, page.matched
     FROM (SELECT sum(matched) AS passages, count(*) AS documents FROM docs) t
     LEFT JOIN page ON 1`,
    params,
  );
  return {
    hits: rows.flatMap((row) =>
      row.seq === null || row.documentId === null
        ? []
        : [{ seq: row.seq, documentId: row.documentId, matched: row.matched ?? 0 }],
    ),
    results: rows[0]?.results ?? 0,
    passages: rows[0]?.passages ?? 0,
    documents: rows[0]?.documents ?? 0,
  };
}

/**
 * Of each of these Documents, up to `most` of its Passages whose own non-overlapping text holds a
 * word of the query, best first by the rank `rankedPage` orders them by (#3989).
 */
export function bestPassagesOf(
  db: Database,
  query: string,
  documentIds: readonly string[],
  most: number,
): Map<string, number[]> {
  const match = keywordQuery(query);
  const best = new Map<string, number[]>();
  if (!match || documentIds.length === 0 || most < 1) return best;
  const legacy = hasLegacyOwn(db);
  // Each Document's Passages by their range of seqs, the ranges first: the index looked up for one
  // Passage at a time took ten times as long at 10,000 Documents (#3989).
  const scoredSql = legacy
    ? `SELECT p.seq, p.document_id, p.position, bm25(passages_own_fts) AS score
       FROM ranges r CROSS JOIN passages_own_fts CROSS JOIN passages p
       WHERE r.own = 1 AND passages_own_fts MATCH ?1 AND passages_own_fts.rowid BETWEEN r.low AND r.high
         AND p.seq = passages_own_fts.rowid AND p.document_id = r.document_id AND p.deleted_at IS NULL
       UNION ALL
       SELECT p.seq, p.document_id, p.position, bm25(passages_fts) AS score
       FROM ranges r CROSS JOIN passages_fts CROSS JOIN passages p
       WHERE r.own = 0 AND passages_fts MATCH ?1 AND passages_fts.rowid BETWEEN r.low AND r.high
         AND p.seq = passages_fts.rowid AND p.document_id = r.document_id AND p.deleted_at IS NULL`
    : `SELECT p.seq, p.document_id, p.position, bm25(passages_own_fts) AS score
       FROM ranges r CROSS JOIN passages_own_fts CROSS JOIN passages p
       WHERE passages_own_fts MATCH ?1 AND passages_own_fts.rowid BETWEEN r.low AND r.high
         AND p.seq = passages_own_fts.rowid AND p.document_id = r.document_id AND p.deleted_at IS NULL`;
  const rangesSql = legacy
    ? `SELECT p.document_id, min(p.seq) AS low, max(p.seq) AS high,
         max(CASE WHEN d.keywords_version >= ?4 THEN 1 ELSE 0 END) AS own
       FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE p.document_id IN (SELECT value FROM json_each(?2))
         AND p.deleted_at IS NULL AND d.deleted_at IS NULL
       GROUP BY p.document_id`
    : `SELECT document_id, min(seq) AS low, max(seq) AS high FROM passages
       WHERE document_id IN (SELECT value FROM json_each(?2)) AND deleted_at IS NULL
       GROUP BY document_id`;
  const rows = db.all<{ seq: number; documentId: string }>(
    `WITH ranges AS MATERIALIZED (${rangesSql}),
     scored AS MATERIALIZED (${scoredSql})
     SELECT seq, document_id AS documentId FROM (
       SELECT seq, document_id,
         row_number() OVER (PARTITION BY document_id ORDER BY score, position, seq) AS nth
       FROM scored
     ) WHERE nth <= ?3 ORDER BY document_id, nth`,
    [
      match,
      JSON.stringify(documentIds),
      most,
      ...(legacy ? [BigInt(OWN_INDEX_CURRENT_SINCE)] : []),
    ],
  );
  for (const row of rows) {
    const seqs = best.get(row.documentId);
    if (seqs) seqs.push(row.seq);
    else best.set(row.documentId, [row.seq]);
  }
  return best;
}

/** Of these Passages, those whose own non-overlapping text holds a word of the query. */
export function passagesHolding(db: Database, query: string, seqs: readonly number[]): Set<number> {
  const match = keywordQuery(query);
  if (!match || seqs.length === 0) return new Set();
  if (!hasLegacyOwn(db)) {
    return new Set(
      db
        .all<{ seq: number }>(
          `SELECT value AS seq FROM json_each(?2) WHERE EXISTS (
             SELECT 1 FROM passages_own_fts WHERE passages_own_fts MATCH ?1 AND passages_own_fts.rowid = value
           )`,
          [match, JSON.stringify(seqs)],
        )
        .map((row) => row.seq),
    );
  }
  return new Set(
    db
      .all<{ seq: number }>(
        `SELECT p.seq FROM passages p JOIN documents d ON d.id = p.document_id
         WHERE p.seq IN (SELECT value FROM json_each(?2))
           AND p.deleted_at IS NULL AND d.deleted_at IS NULL
           AND (
             (d.keywords_version >= ?3 AND EXISTS (
               SELECT 1 FROM passages_own_fts WHERE passages_own_fts MATCH ?1 AND passages_own_fts.rowid = p.seq
             ))
             OR (d.keywords_version < ?3 AND EXISTS (
               SELECT 1 FROM passages_fts WHERE passages_fts MATCH ?1 AND passages_fts.rowid = p.seq
             ))
           )`,
        [match, JSON.stringify(seqs), BigInt(OWN_INDEX_CURRENT_SINCE)],
      )
      .map((row) => row.seq),
  );
}

/** What an agent's search finds (see `rankedPage`): one page, and what the whole search matched. */
export interface SearchPage {
  /**
   * Each with how many of its Document's Passages hold a word of the query (`RankedHit`), and
   * whether it holds one: hybrid search may give a Passage for its meaning alone.
   */
  passages: (WindowedPassage & { matched: number; matches: boolean })[];
  /** How many results all its pages hold. */
  results: number;
  matchedPassages: number;
  matchedDocuments: number;
  /** The words of the query no Document in the search holds (`unmatchedTerms`). */
  unmatched: string[];
}

/**
 * Of these Documents, those whose own non-overlapping text or name holds a word of the query, each
 * with how many of its live Passages hold one: 0 when only its name does.
 */
export function wordsHeld(
  db: Database,
  query: string,
  documentIds: readonly string[],
): Map<string, number> {
  const match = keywordQuery(query);
  const held = new Map<string, number>();
  if (!match || documentIds.length === 0) return held;
  const params = [match, JSON.stringify(documentIds)];
  for (const row of db.all<{ id: string }>(
    `SELECT document_id AS id FROM document_names_fts
     WHERE document_names_fts MATCH ?1 AND document_id IN (SELECT value FROM json_each(?2))`,
    params,
  )) {
    held.set(row.id, 0);
  }
  const rows = hasLegacyOwn(db)
    ? db.all<{ id: string; count: number }>(
        `SELECT id, count(*) AS count FROM (
           SELECT p.document_id AS id
           FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
           JOIN documents d ON d.id = p.document_id
           WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL
             AND d.keywords_version >= ?3 AND p.document_id IN (SELECT value FROM json_each(?2))
           UNION ALL
           SELECT p.document_id AS id
           FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
           JOIN documents d ON d.id = p.document_id
           WHERE passages_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL
             AND d.keywords_version < ?3 AND p.document_id IN (SELECT value FROM json_each(?2))
         ) GROUP BY id`,
        [...params, BigInt(OWN_INDEX_CURRENT_SINCE)],
      )
    : db.all<{ id: string; count: number }>(
        `SELECT p.document_id AS id, count(*) AS count
         FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
         WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL
           AND p.document_id IN (SELECT value FROM json_each(?2))
         GROUP BY p.document_id`,
        params,
      );
  for (const row of rows) {
    held.set(row.id, row.count);
  }
  return held;
}

/**
 * A word the keyword index splits as a phrase match does, whatever surrounds it: in scripts
 * written with spaces, and digits. A Chinese, Japanese or Thai word is split by a dictionary that
 * reads its neighbours, so the index may hold it cut otherwise than the phrase is (#3989).
 */
const SPLIT_ALIKE =
  /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]+$/u;

const HAN_CHARACTER = /^\p{Script=Han}$/u;

/**
 * The live Documents, among `documentIds` (undefined: every Document), a Passage of which holds
 * every word the keyword index can look up of at least one of the phrases, each given by its
 * words, or, for a phrase with no such word, each of its Chinese characters: none of the others can
 * hold a phrase. Null when a phrase has neither, as one all in kana or Hangul: only reading every
 * Document finds it.
 */
export function phraseDocuments(
  db: Database,
  phrases: readonly (readonly string[])[],
  documentIds: readonly string[] | undefined,
): Set<string> | null {
  const queries = new Set<string>();
  const characters: string[][] = [];
  for (const words of phrases) {
    const terms = new Set(words.filter((word) => SPLIT_ALIKE.test(word)).flatMap(keywordTerms));
    if (terms.size > 0) {
      queries.add([...terms].map((term) => `"${term.replaceAll('"', '""')}"`).join(" AND "));
      continue;
    }
    const han = [...new Set(words.filter((word) => HAN_CHARACTER.test(word)))];
    if (han.length === 0) return null;
    characters.push(han);
  }
  const scope = documentIds ? "AND p.document_id IN (SELECT value FROM json_each(?2))" : "";
  const found = new Set<string>();
  for (const query of queries) {
    for (const row of db.all<{ id: string }>(
      `SELECT DISTINCT p.document_id AS id
       FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
       JOIN documents d ON d.id = p.document_id
       WHERE passages_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL ${scope}`,
      documentIds ? [query, JSON.stringify(documentIds)] : [query],
    )) {
      found.add(row.id);
    }
  }
  if (characters.length > 0) {
    // The index holds Chinese as its own words, which a phrase's may cut otherwise ("南京市" holds
    // "南京"): the Passages' own text is read for each character in any form it may take (#3989).
    const params: string[] = documentIds ? [JSON.stringify(documentIds)] : [];
    const holds = characters.map((han) =>
      han
        .map((char) => {
          const forms = rawForms(char);
          params.push(...forms);
          return `(${forms.map(() => "instr(p.text, ?) > 0").join(" OR ")})`;
        })
        .join(" AND "),
    );
    for (const row of db.all<{ id: string }>(
      `SELECT DISTINCT p.document_id AS id FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE p.deleted_at IS NULL AND d.deleted_at IS NULL
       ${documentIds ? "AND p.document_id IN (SELECT value FROM json_each(?))" : ""}
       AND (${holds.map((each) => `(${each})`).join(" OR ")})`,
      params,
    )) {
      found.add(row.id);
    }
  }
  return found;
}

/**
 * The words of the query that no live Passage's text and no Document's name holds, among
 * `documentIds` (undefined: every Document): a fact the AI can judge a search by (#3989).
 */
export function unmatchedTerms(
  db: Database,
  query: string,
  documentIds: readonly string[] | undefined,
): string[] {
  const scope = documentIds ? "AND p.document_id IN (SELECT value FROM json_each(?2))" : "";
  const nameScope = documentIds ? "AND document_id IN (SELECT value FROM json_each(?2))" : "";
  return keywordTerms(query).filter((term) => {
    const quoted = `"${term.replaceAll('"', '""')}"`;
    const params = documentIds ? [quoted, JSON.stringify(documentIds)] : [quoted];
    const held =
      db.get(
        `SELECT 1 FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
         JOIN documents d ON d.id = p.document_id
         WHERE passages_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL ${scope}
         LIMIT 1`,
        params,
      ) ??
      db.get(
        `SELECT 1 FROM document_names_fts n JOIN documents d ON d.id = n.document_id
         WHERE document_names_fts MATCH ?1 AND d.deleted_at IS NULL ${nameScope} LIMIT 1`,
        params,
      );
    return held === undefined;
  });
}

/**
 * Whether a live Passage of a Document other than `except`, and not a copy of its file, holds at
 * least half the search terms of `text`, among `documentIds` (undefined: every Document) but
 * `leftOut` (#1667). A Document that says that much of the same thing, such as an amendment or
 * another edition, may say otherwise. A text with no terms can't be compared, so it counts as held.
 */
export function othersHoldTerms(
  db: Database,
  text: string,
  except: string,
  documentIds: readonly string[] | undefined,
  leftOut: readonly string[],
): boolean {
  const terms = keywordTerms(text);
  if (terms.length === 0) return true;
  const enough = Math.ceil(terms.length / 2);
  const held = new Map<number, number>();
  for (const term of terms) {
    const rows = db.all<{ seq: number }>(
      `SELECT p.seq FROM passages_fts
       JOIN passages p ON p.seq = passages_fts.rowid
       JOIN documents d ON d.id = p.document_id
       WHERE passages_fts MATCH ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL
         AND d.id <> ? AND d.content_hash IS NOT (SELECT content_hash FROM documents WHERE id = ?)
         AND d.id NOT IN (SELECT value FROM json_each(?))
         ${scopeClause(documentIds)}`,
      [
        `"${term.replaceAll('"', '""')}"`,
        except,
        except,
        JSON.stringify(leftOut),
        ...scopeParams(documentIds),
      ],
    );
    for (const { seq } of rows) {
      const count = (held.get(seq) ?? 0) + 1;
      if (count >= enough) return true;
      held.set(seq, count);
    }
  }
  return false;
}

/** How many of a Document's best Passages a text search looks at for one that holds the words. */
const PASSAGES_PER_DOCUMENT = 3;

/**
 * The live Documents, not missing, whose Passages hold every word of the
 * query, the last letters of each still to type, best first, each with its
 * best Passage that holds one of them in its text: a word only in a
 * Document's name, which has an index of its own, doesn't count. See
 * `CoreApi.searchDocumentText`.
 */
export function textSearch(
  db: Database,
  query: string,
  limit: number,
  excludeIds: readonly string[] = [],
): DocumentTextMatch[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];
  // Left out before the limit is applied, so they never take one of its places.
  const excluded = excludeIds.length > 0 ? "AND d.id NOT IN (SELECT value FROM json_each(?))" : "";
  const ranked = db.all<{
    passage_id: string;
    document_id: string;
    page_from: number | null;
    page_to: number | null;
    text: string;
  }>(
    // MATERIALIZED: bm25() can only be worked out before the rows are grouped. The best
    // Documents come first, then a few of each one's best Passages, so a long Document never
    // crowds out the others; twice as many Documents as asked for, as a few may match by name only.
    `WITH scored AS MATERIALIZED (
       SELECT p.seq, p.document_id, p.position, bm25(passages_fts) AS score
       FROM passages_fts
       JOIN passages p ON p.seq = passages_fts.rowid
       JOIN documents d ON d.id = p.document_id
       WHERE passages_fts MATCH ? AND p.deleted_at IS NULL
         AND d.deleted_at IS NULL AND d.file_status <> 'missing' ${excluded}),
     top AS (
       SELECT document_id, min(score) AS best FROM scored
       GROUP BY document_id ORDER BY best LIMIT ?),
     placed AS (
       SELECT s.seq, s.document_id, top.best, row_number() OVER (
         PARTITION BY s.document_id ORDER BY s.score, s.position, s.seq) AS place
       FROM scored s JOIN top ON top.document_id = s.document_id)
     SELECT p.id AS passage_id, p.document_id, p.page_from, p.page_to, p.text
     FROM placed JOIN passages p ON p.seq = placed.seq
     WHERE placed.place <= ?
     ORDER BY placed.best, placed.document_id, placed.place`,
    [
      terms.map(termQuery).join(" AND "),
      ...(excludeIds.length > 0 ? [JSON.stringify(excludeIds)] : []),
      BigInt(limit * 2),
      BigInt(PASSAGES_PER_DOCUMENT),
    ],
  );
  const matches: DocumentTextMatch[] = [];
  const seen = new Set<string>();
  for (const row of ranked) {
    if (seen.has(row.document_id)) continue;
    const { excerpt, highlights } = excerptOf(row.text, terms);
    if (highlights.length === 0) continue;
    seen.add(row.document_id);
    matches.push({
      documentId: row.document_id,
      passageId: row.passage_id,
      pageFrom: row.page_from,
      pageTo: row.page_to,
      excerpt,
      highlights,
      atMs: null,
    });
    if (matches.length === limit) break;
  }
  return matches;
}

/**
 * The same file at two paths is two Documents with the same Passages (ADR-0010).
 * Search shows each Passage once: every `seq` in the rankings is replaced by
 * that of one copy, and each ranking keeps a Passage's first place. The copy
 * kept is in a Document whose file can be opened, if one is, else the
 * earliest added. Search is limited to the Search scope beforehand, so the
 * copy kept is always one inside it.
 */
export function distinctPassages(
  db: Database,
  rankings: readonly (readonly number[])[],
): number[][] {
  const seqs = [...new Set(rankings.flat())];
  if (seqs.length < 2) return rankings.map((ranking) => [...ranking]);
  const rows = db.all<{ seq: number; key: string }>(
    `SELECT p.seq,
       coalesce(p.content_hash, 'seq:' || p.seq) || ':' || p.position || ':' || length(p.text) AS key
     FROM passages p JOIN documents d ON d.id = p.document_id
     WHERE p.seq IN (SELECT value FROM json_each(?))
     ORDER BY d.file_status <> 'available', d.created_at, d.rowid`,
    [JSON.stringify(seqs)],
  );
  const kept = new Map<string, number>();
  const keyOf = new Map<number, string>();
  for (const row of rows) {
    keyOf.set(row.seq, row.key);
    if (!kept.has(row.key)) kept.set(row.key, row.seq);
  }
  return rankings.map((ranking) => {
    const seen = new Set<number>();
    const distinct: number[] = [];
    for (const seq of ranking) {
      const key = keyOf.get(seq);
      const canonical = key === undefined ? seq : (kept.get(key) ?? seq);
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      distinct.push(canonical);
    }
    return distinct;
  });
}

/** A Passage's `seq` and its fused score: higher is better. */
export interface ScoredSeq {
  seq: number;
  score: number;
}

/**
 * Of these Passages, those with no vector from the current embedding model
 * (`modelId`), such as a Document's not yet embedded after embeddings were
 * turned on: only keyword search can rank them.
 */
export function keywordOnlyPassages(
  db: Database,
  seqs: readonly number[],
  modelId: string,
): Set<number> {
  if (seqs.length === 0) return new Set();
  const rows = db.all<{ seq: number }>(
    `SELECT p.seq FROM passages p JOIN documents d ON d.id = p.document_id
     WHERE p.seq IN (SELECT value FROM json_each(?))
       AND (p.embedding IS NULL OR d.embedding_model IS NOT ?)`,
    [JSON.stringify(seqs), modelId],
  );
  return new Set(rows.map((row) => row.seq));
}

/**
 * Fuses ranked lists of `seq`s by reciprocal rank fusion: the best `limit`,
 * best first, with their fused scores.
 *
 * `keywordOnly` are Passages that only the first list, keyword search's, can
 * hold (see `keywordOnlyPassages`): their rank there counts once for each
 * list that isn't empty, as if vector search had ranked them as keyword
 * search did, so having no vector yet neither drops them nor ranks them below
 * Passages both lists hold. While vector search returns nothing (embeddings
 * are off, or the query couldn't be embedded), nothing changes.
 */
export function fuseRankingScores(
  rankings: readonly (readonly number[])[],
  limit: number,
  keywordOnly: ReadonlySet<number> = new Set(),
): ScoredSeq[] {
  const scores = new Map<number, number>();
  const lists = rankings.filter((ranking) => ranking.length > 0).length;
  rankings.forEach((ranking, list) => {
    ranking.forEach((seq, index) => {
      const counted = list === 0 && keywordOnly.has(seq) ? lists : 1;
      scores.set(seq, (scores.get(seq) ?? 0) + counted / (RRF_K + index + 1));
    });
  });
  // Ties keep the order of first appearance: the keyword list's order comes first.
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([seq, score]) => ({ seq, score }));
}

/** Fuses ranked lists of `seq`s by reciprocal rank fusion: the best `limit`, best first. */
export function fuseRankings(
  rankings: readonly (readonly number[])[],
  limit: number,
  keywordOnly?: ReadonlySet<number>,
): number[] {
  return fuseRankingScores(rankings, limit, keywordOnly).map((hit) => hit.seq);
}

interface ResultRow {
  seq: number;
  passage_id: string;
  document_id: string;
  document_name: string;
  page_from: number | null;
  page_to: number | null;
  position: number;
  text: string;
}

/** The live Passages with these `seq`s, in the order given. */
export function passagesBySeq(db: Database, seqs: readonly number[]): PassageSearchResult[] {
  if (seqs.length === 0) return [];
  const rows = db.all<ResultRow>(
    `SELECT p.seq, p.id AS passage_id, p.document_id, d.name AS document_name,
       p.page_from, p.page_to, p.position, p.text
     FROM passages p JOIN documents d ON d.id = p.document_id
     WHERE p.seq IN (SELECT value FROM json_each(?))
       AND p.deleted_at IS NULL AND d.deleted_at IS NULL`,
    [JSON.stringify(seqs)],
  );
  const bySeq = new Map(rows.map((row) => [row.seq, row]));
  return seqs.flatMap((seq) => {
    const row = bySeq.get(seq);
    return row
      ? [
          {
            passageId: row.passage_id,
            documentId: row.document_id,
            documentName: row.document_name,
            pageFrom: row.page_from,
            pageTo: row.page_to,
            position: row.position,
            text: row.text,
          },
        ]
      : [];
  });
}

/** A live Passage as the document-search Tool sees it: with its sliding window and its Document. */
export interface WindowedPassage extends PassageSearchResult {
  /** The exact range read from the laid-out cue Units of a live Transcript. */
  liveCueWindow?: { start: number; end: number };
  seq: number;
  documentKind: DocumentKind;
  /** The version of the Document the Passage was built from. */
  contentHash: string;
  /** Positions of the first and last Passage in this Passage's sliding window. */
  windowFrom: number;
  windowTo: number;
  /**
   * How relevant the search Tool found it among the Passages it returned: 0
   * the most. Set by the search Tool only (see ./searchTool), which returns
   * Passages in reading order: a window too small for all of them keeps the
   * most relevant (see ../answers/window).
   */
  rank?: number;
  /**
   * How relevant the reranker found it, when search reranked and it was one
   * of the hits: the reranker's score, from 0 to 1 (the built-in model's,
   * Cohere's and Voyage's), higher is better. None when search kept its own
   * order: reranking off, the built-in model not downloaded yet, or a
   * reranking service that couldn't be used. Set by the search Tool only.
   */
  relevance?: number;
}

interface WindowedRow extends ResultRow {
  document_kind: string;
  content_hash: string | null;
  window_from: number;
  window_to: number;
}

const WINDOWED_COLUMNS = `p.seq, p.id AS passage_id, p.document_id, d.name AS document_name,
  d.kind AS document_kind, coalesce(p.content_hash, d.content_hash) AS content_hash,
  p.page_from, p.page_to, p.position, p.window_from, p.window_to, p.text`;

const toWindowed = (row: WindowedRow): WindowedPassage => ({
  seq: row.seq,
  passageId: row.passage_id,
  documentId: row.document_id,
  documentName: row.document_name,
  documentKind: row.document_kind as DocumentKind,
  contentHash: row.content_hash ?? "",
  pageFrom: row.page_from,
  pageTo: row.page_to,
  position: row.position,
  windowFrom: row.window_from,
  windowTo: row.window_to,
  text: row.text,
});

/** The live Passages with these `seq`s, in the order given, with their windows. */
export function windowedPassagesBySeq(db: Database, seqs: readonly number[]): WindowedPassage[] {
  if (seqs.length === 0) return [];
  const rows = db.all<WindowedRow>(
    `SELECT ${WINDOWED_COLUMNS}
     FROM passages p JOIN documents d ON d.id = p.document_id
     WHERE p.seq IN (SELECT value FROM json_each(?))
       AND p.deleted_at IS NULL AND d.deleted_at IS NULL`,
    [JSON.stringify(seqs)],
  );
  const bySeq = new Map(rows.map((row) => [row.seq, row]));
  return seqs.flatMap((seq) => {
    const row = bySeq.get(seq);
    return row ? [toWindowed(row)] : [];
  });
}

/** A live Passage of a live Document, with its window; null for any other. */
export function livePassage(db: Database, passageId: string): WindowedPassage | null {
  const row = db.get<WindowedRow>(
    `SELECT ${WINDOWED_COLUMNS}
     FROM passages p JOIN documents d ON d.id = p.document_id
     WHERE p.id = ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL`,
    [passageId],
  );
  return row ? toWindowed(row) : null;
}

/** The live Passages of a live Document at positions `from` to `to`, in reading order. */
export function passagesBetween(
  db: Database,
  documentId: string,
  from: number,
  to: number,
): WindowedPassage[] {
  return db
    .all<WindowedRow>(
      `SELECT ${WINDOWED_COLUMNS}
       FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE p.document_id = ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL
         AND p.position BETWEEN ? AND ?
       ORDER BY p.position`,
      [documentId, BigInt(from), BigInt(to)],
    )
    .map(toWindowed);
}

/** Live Passages covering or, when `overlapping`, intersecting pages `from` to `to`, in reading order. */
export function passagesCovering(
  db: Database,
  documentId: string,
  from: number | null,
  to: number | null,
  overlapping = false,
): (WindowedPassage & { id: string })[] {
  const range = from === null || to === null ? "" : "AND p.page_from <= ? AND p.page_to >= ?";
  const params =
    from === null || to === null
      ? []
      : overlapping
        ? [BigInt(to), BigInt(from)]
        : [BigInt(from), BigInt(to)];
  return db
    .all<WindowedRow>(
      `SELECT ${WINDOWED_COLUMNS}
       FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE p.document_id = ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL
         AND p.content_hash = d.content_hash ${range}
       ORDER BY p.position`,
      [documentId, ...params],
    )
    .map((row) => {
      const passage = toWindowed(row);
      return { ...passage, id: passage.passageId };
    });
}

/**
 * The live Passages of one sliding window of a Document, in reading order:
 * those whose own window range takes in `window`. With windows of 3 and step 1,
 * window w holds the Passages at positions w, w + 1 and w + 2.
 */
export function passagesInWindow(
  db: Database,
  documentId: string,
  window: number,
): WindowedPassage[] {
  return db
    .all<WindowedRow>(
      `SELECT ${WINDOWED_COLUMNS}
       FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE p.document_id = ? AND p.deleted_at IS NULL AND d.deleted_at IS NULL
         AND p.window_from <= ? AND p.window_to >= ?
       ORDER BY p.position`,
      [documentId, BigInt(window), BigInt(window)],
    )
    .map(toWindowed);
}
