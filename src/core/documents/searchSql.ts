import type { Database } from "../storage";
import { bestInOrder } from "./documentOrder";
import { indexedTextSql } from "./indexedText";
import { OWN_INDEX_CURRENT_SINCE } from "./ownIndexVersion";
import type { RankedPage } from "./search";

const indexedDocument = indexedTextSql("d", "coalesce(d.content_hash, 'id:' || d.id)");

/**
 * The SQL of keyword search over `passages_own_fts`, each Passage's own non-overlapping words,
 * falling back to `passages_fts` for the Documents `upgradeKeywordIndex` hasn't reached yet (#3989).
 */

/** Whether any live Document with live Passages still waits for `upgradeKeywordIndex` to populate `passages_own_fts`. */
export const hasLegacyOwn = (db: Database): boolean =>
  db.get(
    `SELECT 1 FROM documents d
     WHERE d.deleted_at IS NULL AND d.processing_version != 0 AND d.keywords_version < ?
       AND EXISTS (SELECT 1 FROM passages p WHERE p.document_id = d.id AND p.deleted_at IS NULL)
     LIMIT 1`,
    [BigInt(OWN_INDEX_CURRENT_SINCE)],
  ) !== undefined;

/** `rankedPage`'s `texts`: each matching Passage and its score; ?7 is the own-index version. */
export const rankedTextsSql = (legacy: boolean, scoped: (column: string) => string): string =>
  legacy
    ? `texts AS (
         SELECT p.seq, p.document_id, p.position, bm25(passages_own_fts) AS score
         FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
         JOIN documents d ON d.id = p.document_id
         WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
           AND d.keywords_version >= ?7 ${scoped("p.document_id")}
         UNION ALL
         SELECT p.seq, p.document_id, p.position, bm25(passages_fts) AS score
         FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
         JOIN documents d ON d.id = p.document_id
         WHERE passages_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
           AND d.keywords_version < ?7 ${scoped("p.document_id")}
       )`
    : `texts AS (
         SELECT p.seq, p.document_id, p.position, bm25(passages_own_fts) AS score
         FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
         JOIN documents d ON d.id = p.document_id
         WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0 ${scoped("p.document_id")}
       )`;

/** `rankedPage`'s `best`, `docs` and `results`, a Document once or every matching Passage. */
// For `byDocument`, group matching Passages by Document before joining `names` and unioning
// name-only Documents: avoids materialising every matching Passage row with a temp B-tree (#3989).
export const rankedResultsSql = (byDocument: boolean): string =>
  byDocument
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
             min(b.score) OVER (PARTITION BY ${indexedDocument}) AS score,
             row_number() OVER (
               PARTITION BY ${indexedDocument}
               ORDER BY d.file_status <> 'available', d.created_at, d.rowid
             ) AS copy
           FROM best b JOIN documents d ON d.id = b.document_id WHERE d.deleted_at IS NULL AND d.processing_version != 0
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
             min(b.score) OVER (PARTITION BY ${indexedDocument}) AS score,
             row_number() OVER (
               PARTITION BY ${indexedDocument}
               ORDER BY d.file_status <> 'available', d.created_at, d.rowid
             ) AS copy
           FROM best b JOIN documents d ON d.id = b.document_id WHERE d.deleted_at IS NULL AND d.processing_version != 0
         ) WHERE copy = 1
       ),
       results AS (
         SELECT h.seq, h.document_id, d.matched, h.score, h.position
         FROM hits h JOIN docs d USING (document_id)
         WHERE (h.text = 1 OR d.matched = 0)
           AND h.seq NOT IN (SELECT value FROM json_each(?4))
       )`;

/** `bestPassagesOf`'s `ranges` and `scored`; ?4 is the own-index version. */
export function bestPassagesSql(legacy: boolean) {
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
         AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
       GROUP BY p.document_id`
    : `SELECT p.document_id, min(p.seq) AS low, max(p.seq) AS high
       FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE p.document_id IN (SELECT value FROM json_each(?2)) AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
       GROUP BY p.document_id`;
  return { scoredSql, rangesSql };
}

/** Of these Passages, those whose own text holds a word of the query. */
export function passagesHoldingOwn(
  db: Database,
  match: string,
  seqs: readonly number[],
): Set<number> {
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
           AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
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

/** For each of these Documents, how many of its live Passages hold a word of the query. */
export function ownWordCounts(
  db: Database,
  params: [string, string],
): { id: string; count: number }[] {
  return hasLegacyOwn(db)
    ? db.all<{ id: string; count: number }>(
        `SELECT id, count(*) AS count FROM (
           SELECT p.document_id AS id
           FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
           JOIN documents d ON d.id = p.document_id
           WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
             AND d.keywords_version >= ?3 AND p.document_id IN (SELECT value FROM json_each(?2))
           UNION ALL
           SELECT p.document_id AS id
           FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
           JOIN documents d ON d.id = p.document_id
           WHERE passages_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
             AND d.keywords_version < ?3 AND p.document_id IN (SELECT value FROM json_each(?2))
         ) GROUP BY id`,
        [...params, BigInt(OWN_INDEX_CURRENT_SINCE)],
      )
    : db.all<{ id: string; count: number }>(
        `SELECT p.document_id AS id, count(*) AS count
         FROM passages_own_fts JOIN passages p ON p.seq = passages_own_fts.rowid
         JOIN documents d ON d.id = p.document_id
         WHERE passages_own_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0
           AND p.document_id IN (SELECT value FROM json_each(?2))
         GROUP BY p.document_id`,
        params,
      );
}

/** Looked at beyond a page's end for what is ranked alike there: past it, the search runs again. */
const ROOM_FOR_ALIKE = 3000;

/** Exact SQL implementation of `rankedPage`, also called directly by parity tests (#3989). */
export function rankedPageSql(
  db: Database,
  match: string,
  nameWeight: number,
  legacy: boolean,
  documentIds: readonly string[] | undefined,
  options: {
    byDocument: boolean;
    offset: number;
    count: number;
    skip?: readonly (string | number)[];
  },
): RankedPage {
  // ?1 the query, ?2 the name's weight, ?3 the scope, ?4 what to skip, ?5 the page's end,
  // ?6 how many to look at beyond it, ?7 own-index version.
  const scoped = (column: string) =>
    documentIds ? `AND ${column} IN (SELECT value FROM json_each(?3))` : "";
  const textsCte = rankedTextsSql(legacy, scoped);
  const bestAndResults = rankedResultsSql(options.byDocument === true);
  const end = options.offset + options.count;
  const best = (room: number) =>
    db.all<{
      passages: number | null;
      documents: number;
      results: number;
      seq: number | null;
      documentId: string | null;
      matched: number | null;
      score: number;
      position: number;
    }>(
      `WITH
     names AS MATERIALIZED (
       SELECT document_id, ?2 * bm25(document_names_fts) AS score
       FROM document_names_fts WHERE document_names_fts MATCH ?1 ${scoped("document_id")}
     ),
     ${textsCte},
     ${bestAndResults},
     ranked AS MATERIALIZED (
       SELECT seq, document_id, matched, score, position FROM results
       ORDER BY score, position LIMIT ?5 + ?6
     ),
     edge AS MATERIALIZED (
       SELECT score AS worst, position AS last FROM ranked
       ORDER BY score, position LIMIT 1 OFFSET min(?5, (SELECT count(*) FROM ranked)) - 1
     ),
     page AS (
       SELECT ranked.* FROM edge CROSS JOIN ranked
       WHERE score < worst OR (score = worst AND position <= last)
     )
     SELECT t.passages, t.documents, (SELECT count(*) FROM results) AS results,
       page.seq, page.document_id AS documentId, page.matched, page.score, page.position
     FROM (SELECT sum(matched) AS passages, count(*) AS documents FROM docs) t
     LEFT JOIN page ON 1`,
      [
        match,
        nameWeight,
        JSON.stringify(documentIds ?? []),
        JSON.stringify(options.skip ?? []),
        BigInt(end),
        BigInt(room),
        ...(legacy ? [BigInt(OWN_INDEX_CURRENT_SINCE)] : []),
      ],
    );
  let rows = best(ROOM_FOR_ALIKE);
  if (rows.length === end + ROOM_FOR_ALIKE) rows = best(rows[0]?.results ?? 0);
  const ranked = rows.flatMap(({ seq, documentId, matched, score, position }) =>
    seq === null || documentId === null
      ? []
      : [{ seq, documentId, matched: matched ?? 0, score, position }],
  );
  return {
    hits: bestInOrder(db, ranked, end, (a, b) => a.score - b.score || a.position - b.position)
      .slice(options.offset)
      .map(({ seq, documentId, matched }) => ({ seq, documentId, matched })),
    results: rows[0]?.results ?? 0,
    passages: rows[0]?.passages ?? 0,
    documents: rows[0]?.documents ?? 0,
  };
}
