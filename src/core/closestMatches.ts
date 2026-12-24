/**
 * ⌘K's "Closest matches", for when nothing holds every word typed: the Documents and Notes that hold
 * at least two of them, in their name or anywhere in their text, the most first. It is the User's own
 * search: small words, as "sent" or "给" is in what a person remembers of a file, don't count.
 */
import type { ClosestMatch, DocumentTextMatch } from "./api";
import { headingAboveBlock } from "./mindIndexSearch";
import type { Database } from "./storage";
import { excerptOf, findTerms, searchTerms, termQuery } from "./wordSearch";

/** Words of a sentence about a file, besides the stopwords, that say nothing of which file it is. */
const SMALL_WORDS: ReadonlySet<string> = new Set([
  ..."i me my mine we us our he him his she her if so but not no all any some last next sent send sending got get gave give given made make said say told wrote".split(
    " ",
  ),
  ..."我 我们 你 你们 他 她 它 他们 发 发给 发送 给 寄 写 说 就 也 还 又 从 到 去 来 让 跟 向 不 没 没有 所 关于 份 封 篇 次 些 那份 这份 上次 上个 下个 月".split(
    " ",
  ),
]);

const MOST = 10;
const LEAST_WORDS = 2;
const MOST_TERMS = 12;
/** How many of each one's best passages are read for the one with the most of the words. */
const READ_EACH = 10;
const IN = "IN (SELECT value FROM json_each(?))";

type Term = readonly string[];

interface Holding {
  words: number;
  /** How rare its words are: "Lin" says more of which file it is than "report". */
  weight: number;
}

/** Each id with how many of the terms hold it, those held by enough of them, best first. */
function ranked(holders: readonly ReadonlySet<string>[], all: number): string[] {
  const held = new Map<string, Holding>();
  for (const ids of holders) {
    const weight = Math.log(1 + all / Math.max(1, ids.size));
    for (const id of ids) {
      const before = held.get(id) ?? { words: 0, weight: 0 };
      held.set(id, { words: before.words + 1, weight: before.weight + weight });
    }
  }
  return [...held]
    .filter(([, { words }]) => words >= LEAST_WORDS)
    .sort(([, a], [, b]) => b.words - a.words || b.weight - a.weight)
    .map(([id]) => id);
}

const wordsIn = (text: string, terms: readonly Term[]) =>
  terms.filter((term) => findTerms(text, [term]).length > 0).length;

/** Of the rows of one item, the one with the most of the words, the best ranked among equals. */
function fullest<Row extends { text: string }>(rows: readonly Row[], terms: readonly Term[]) {
  let best: { row: Row; words: number } | null = null;
  for (const row of rows) {
    const words = wordsIn(row.text, terms);
    if (words > (best?.words ?? 0)) best = { row, words };
  }
  return best?.row ?? null;
}

export function closestMatches(
  db: Database,
  query: string,
  options: {
    /** The Notes that are listed anywhere. */
    listed: ReadonlySet<string>;
    excludeDocumentIds: readonly string[];
    /** A Transcript's match, with when its words were said. */
    saidAt(match: DocumentTextMatch): DocumentTextMatch;
  },
): ClosestMatch[] {
  const terms = searchTerms(query, SMALL_WORDS).slice(0, MOST_TERMS);
  if (terms.length < LEAST_WORDS) return [];

  const titles = db
    .all<{ id: string; title: string }>(
      `SELECT id, coalesce(nullif(title, ''), auto_title, '') AS title FROM minds
       WHERE deleted_at IS NULL`,
    )
    .filter(({ id }) => options.listed.has(id));
  const documents = new Set(
    db
      .all<{ id: string }>(
        `SELECT id FROM documents WHERE deleted_at IS NULL AND processing_version != 0 AND file_status <> 'missing'
           AND id NOT ${IN}`,
        [JSON.stringify(options.excludeDocumentIds)],
      )
      .map(({ id }) => id),
  );
  const notes = new Set(titles.map(({ id }) => id));
  const holders = terms.map((term) => {
    const match = termQuery(term);
    const ids = db.all<{ id: string }>(
      `SELECT DISTINCT p.document_id AS id FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
       WHERE passages_fts MATCH ? AND p.deleted_at IS NULL
       UNION SELECT document_id FROM document_names_fts WHERE document_names_fts MATCH ?
       UNION SELECT b.mind_id FROM mind_blocks_fts JOIN mind_blocks b ON b.seq = mind_blocks_fts.rowid
       WHERE mind_blocks_fts MATCH ? AND b.deleted_at IS NULL`,
      [match, match, match],
    );
    const named = titles.filter(({ title }) => findTerms(title, [term]).length > 0);
    return new Set(
      [...ids, ...named].flatMap(({ id }) => (documents.has(id) || notes.has(id) ? [id] : [])),
    );
  });
  const best = ranked(holders, documents.size + notes.size).slice(0, MOST);
  if (best.length === 0) return [];

  const any = terms.map(termQuery).join(" OR ");
  const passages = Map.groupBy(
    db.all<{
      id: string;
      document_id: string;
      page_from: number | null;
      page_to: number | null;
      text: string;
    }>(
      `WITH scored AS MATERIALIZED (
         SELECT p.seq, p.document_id, bm25(passages_fts) AS score
         FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid
         WHERE passages_fts MATCH ? AND p.deleted_at IS NULL AND p.document_id ${IN}),
       placed AS (
         SELECT seq, score, row_number() OVER (PARTITION BY document_id ORDER BY score) AS place
         FROM scored)
       SELECT p.id, p.document_id, p.page_from, p.page_to, p.text
       FROM placed JOIN passages p ON p.seq = placed.seq
       WHERE placed.place <= ? ORDER BY placed.score`,
      [any, JSON.stringify(best), BigInt(READ_EACH)],
    ),
    (row) => row.document_id,
  );
  const blocks = Map.groupBy(
    db.all<{ mind_id: string; block_id: string; position: number; text: string }>(
      `SELECT b.mind_id, b.block_id, b.position, b.text
       FROM mind_blocks_fts JOIN mind_blocks b ON b.seq = mind_blocks_fts.rowid
       WHERE mind_blocks_fts MATCH ? AND b.deleted_at IS NULL AND b.mind_id ${IN}
       ORDER BY bm25(mind_blocks_fts), b.position`,
      [any, JSON.stringify(best)],
    ),
    (row) => row.mind_id,
  );

  return best.map((id): ClosestMatch => {
    if (notes.has(id)) {
      const row = fullest(blocks.get(id) ?? [], terms);
      return {
        kind: "note",
        mindId: id,
        found: row && {
          mindId: id,
          blockId: row.block_id,
          heading: headingAboveBlock(db, id, row.position),
          ...excerptOf(row.text.replaceAll("\n", " "), terms),
        },
      };
    }
    const row = fullest(passages.get(id) ?? [], terms);
    return {
      kind: "document",
      documentId: id,
      found:
        row &&
        options.saidAt({
          documentId: id,
          passageId: row.id,
          pageFrom: row.page_from,
          pageTo: row.page_to,
          ...excerptOf(row.text, terms),
          atMs: null,
        }),
    };
  });
}
