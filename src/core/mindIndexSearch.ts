/**
 * FTS5 queries over `mind_blocks` / `mind_blocks_fts`: both whole-Library ⌘K search and scoped
 * closest-Block search for Note conversations (#4854).
 */
import { NOTE_TAB_NODE } from "./api";
import { countMatchedTerms, isKeywordHitClose } from "./documents/closestSearch";
import { keywordQueryFromTerms, keywordTerms } from "./documents/keywords";
import { type LeadingLine, leadingLinesOf } from "./mindSearchText";
import type { Database } from "./storage";
import { holdsNumbers, phraseTerm, termQuery } from "./wordSearch";

const IN = "IN (SELECT value FROM json_each(?))";

export interface MindBlockRow {
  readonly mind_id: string;
  readonly block_id: string;
  readonly position: number;
  readonly text: string;
}

export interface ClosestMindBlockHit {
  readonly mindId: string;
  readonly blockId: string;
  readonly text: string;
  readonly heading: string;
  readonly keywordScore: number;
}

export interface ClosestMindBlocksResult {
  readonly hits: readonly ClosestMindBlockHit[];
  readonly searchedMindIds: readonly string[];
}

/** Each Mind's best Block for an FTS5 query, best Mind first. */
export function bestMindBlocks(
  db: Database,
  match: string,
  mindIds: readonly string[] | null,
  limit: number,
): MindBlockRow[] {
  return db.all<MindBlockRow>(
    // MATERIALIZED: bm25() can only be worked out before the rows are grouped.
    `WITH scored AS MATERIALIZED (
       SELECT b.mind_id, b.seq, bm25(mind_blocks_fts) AS score
       FROM mind_blocks_fts
       JOIN mind_blocks b ON b.seq = mind_blocks_fts.rowid
       JOIN minds m ON m.id = b.mind_id
       WHERE mind_blocks_fts MATCH ? AND b.deleted_at IS NULL AND m.deleted_at IS NULL
         ${mindIds ? `AND b.mind_id ${IN}` : ""})
     SELECT b.mind_id, b.block_id, b.position, b.text FROM (
       SELECT seq, min(score) AS best FROM scored GROUP BY mind_id ORDER BY best LIMIT ?
     ) top
     JOIN mind_blocks b ON b.seq = top.seq
     ORDER BY top.best`,
    [match, ...(mindIds ? [JSON.stringify(mindIds)] : []), BigInt(limit)],
  );
}

const mindsWithTerm = (db: Database, term: readonly string[]) =>
  db
    .all<{ mind_id: string }>(
      `SELECT DISTINCT b.mind_id FROM mind_blocks_fts
       JOIN mind_blocks b ON b.seq = mind_blocks_fts.rowid
       WHERE mind_blocks_fts MATCH ? AND b.deleted_at IS NULL`,
      [termQuery(term)],
    )
    .map((row) => row.mind_id);

/** The Minds that hold every term, in any of their Blocks. */
export function mindsWithEveryTerm(db: Database, terms: readonly (readonly string[])[]): string[] {
  const [first, ...rest] = terms;
  let common = first ? mindsWithTerm(db, first) : [];
  for (const term of rest) {
    if (common.length === 0) break;
    const ids = new Set(mindsWithTerm(db, term));
    common = common.filter((id) => ids.has(id));
  }
  return common;
}

/**
 * Each Mind's best Block for the words typed, with the words to mark in it: first the Minds where
 * they stand one after another as typed, then those with a Block that holds them all, then those
 * that hold them in different Blocks.
 */
export function mindBlocksWith(
  db: Database,
  query: string,
  terms: string[][],
  limit: number,
): { row: MindBlockRow; words: string[][] }[] {
  const found: { row: MindBlockRow; words: string[][] }[] = [];
  const held = new Set<string>();
  const add = (rows: readonly MindBlockRow[], words: string[][], whole = true) => {
    for (const row of rows) {
      if (found.length === limit || held.has(row.mind_id)) continue;
      if (whole && !holdsNumbers(row.text, words)) continue;
      held.add(row.mind_id);
      found.push({ row, words });
    }
  };
  const phrase = phraseTerm(query);
  if (phrase) add(bestMindBlocks(db, termQuery(phrase), null, limit), [phrase]);
  if (found.length < limit) {
    add(bestMindBlocks(db, terms.map(termQuery).join(" AND "), null, limit), terms);
  }
  if (terms.length > 1 && found.length < limit) {
    const others = mindsWithEveryTerm(db, terms).filter((id) => !held.has(id));
    if (others.length > 0) {
      const any = terms.map(termQuery).join(" OR ");
      add(bestMindBlocks(db, any, others, limit - found.length), terms, false);
    }
  }
  return found;
}

export function headingAboveBlock(db: Database, mindId: string, position: number): string {
  return (
    db
      .get<{ text: string }>(
        `SELECT text FROM mind_blocks
         WHERE mind_id = ? AND kind = 'heading' AND position < ? AND deleted_at IS NULL
         ORDER BY position DESC LIMIT 1`,
        [mindId, position],
      )
      ?.text.split("\n")[0] ?? ""
  );
}

/**
 * Scoped closest Blocks across `mindIds` (filtered BEFORE scoring in SQL) using the same
 * keyword closeness rule as Document search (#4854).
 */
export function searchScopedMindBlocks(
  db: Database,
  query: string,
  mindIds: readonly string[],
  limit: number,
  unsearchedMindIds: ReadonlySet<string> = new Set(),
): ClosestMindBlocksResult {
  if (mindIds.length === 0 || limit <= 0) {
    return { hits: [], searchedMindIds: [] };
  }
  const scopedIds = [...new Set(mindIds)];
  const searchedMindIds = db
    .all<{ id: string }>(
      `SELECT id FROM minds
       WHERE id ${IN} AND deleted_at IS NULL AND kind = 'mind'`,
      [JSON.stringify(scopedIds)],
    )
    .map((row) => row.id)
    .filter((id) => !unsearchedMindIds.has(id));
  const terms = keywordTerms(query);
  const match = keywordQueryFromTerms(terms);
  if (!match || terms.length === 0 || searchedMindIds.length === 0) {
    return { hits: [], searchedMindIds };
  }

  const rows = db.all<{
    mind_id: string;
    block_id: string;
    kind: string;
    position: number;
    text: string;
    title: string;
    score: number;
  }>(
    `SELECT b.mind_id, b.block_id, b.kind, b.position, b.text,
       coalesce(nullif(m.title, ''), m.auto_title, '') AS title,
       bm25(mind_blocks_fts) AS score
     FROM mind_blocks_fts
     JOIN mind_blocks b ON b.seq = mind_blocks_fts.rowid
     JOIN minds m ON m.id = b.mind_id
     WHERE mind_blocks_fts MATCH ? AND b.deleted_at IS NULL AND m.deleted_at IS NULL
       AND b.mind_id ${IN}
     ORDER BY score, b.position, b.seq
     LIMIT ?`,
    [match, JSON.stringify(searchedMindIds), BigInt(Math.max(limit * 4, 20))],
  );
  if (rows.length === 0) return { hits: [], searchedMindIds };

  const totalBlocks = Number(
    db.get<{ c: number }>("SELECT count(*) AS c FROM mind_blocks WHERE deleted_at IS NULL")?.c ?? 0,
  );
  const hits: ClosestMindBlockHit[] = [];
  for (const row of rows) {
    const matchedTerms = countMatchedTerms(terms, row.text, row.title);
    if (
      !isKeywordHitClose({
        matchedTerms,
        queryTermCount: terms.length,
        bm25Score: row.score,
        corpusRows: totalBlocks,
        scopedDocuments: searchedMindIds.length,
      })
    ) {
      continue;
    }
    hits.push({
      mindId: row.mind_id,
      blockId: row.block_id,
      text: row.text,
      heading:
        row.kind === "heading"
          ? (row.text.split("\n")[0] ?? "")
          : headingAboveBlock(db, row.mind_id, row.position),
      keywordScore: row.score,
    });
    if (hits.length >= limit) break;
  }
  return { hits, searchedMindIds };
}

/** First `limit` non-empty lines per Mind from `mind_blocks`, for all Minds or just `mindIds`. */
export function leadingLinesFromBlocks(
  db: Database,
  limit: number,
  mindIds?: readonly string[],
): Map<string, LeadingLine[]> {
  const filled = new Map<string, LeadingLine[]>();
  if (mindIds && mindIds.length === 0) return filled;
  const rows = db.all<{ mind_id: string; kind: string; text: string }>(
    `SELECT mind_id, kind, text FROM (
       SELECT b.mind_id, b.kind, b.text,
         ROW_NUMBER() OVER (PARTITION BY b.mind_id ORDER BY b.position) AS n
       FROM mind_blocks b JOIN minds m ON m.id = b.mind_id
       WHERE ${mindIds ? `b.mind_id ${IN} AND ` : ""}b.deleted_at IS NULL AND m.deleted_at IS NULL
         AND b.kind <> ? AND trim(b.text) <> '')
     WHERE n <= ?
     ORDER BY mind_id, n`,
    [...(mindIds ? [JSON.stringify(mindIds)] : []), NOTE_TAB_NODE, BigInt(limit)],
  );
  for (const row of rows) {
    const lines = filled.get(row.mind_id) ?? [];
    lines.push(...leadingLinesOf([row], limit));
    filled.set(row.mind_id, lines);
  }
  return filled;
}
