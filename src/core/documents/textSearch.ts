import { workedIndexText } from "../answers/workedCells";
import type { DocumentTextMatch } from "../api";
import type { Database } from "../storage";
import { excerptOf, holdsNumbers, phraseTerm, searchTerms, termQuery } from "../wordSearch";
import { compareDocuments } from "./documentOrder";
import type { PageText } from "./passages";
import { transcriptPassageSpeakerNames } from "./transcriptSearch";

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
  pageTexts?: (
    documentId: string,
    contentHash: string,
    from: number | null,
    to: number | null,
  ) => readonly PageText[],
): DocumentTextMatch[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];
  // Left out before the limit is applied, so they never take one of its places.
  const excluded = excludeIds.length > 0 ? "AND d.id NOT IN (SELECT value FROM json_each(?))" : "";
  const ranked = (match: string) =>
    db
      .all<{
        passage_id: string;
        document_id: string;
        page_from: number | null;
        page_to: number | null;
        text: string;
        best: number;
        name: string;
        path: string | null;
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
         AND d.deleted_at IS NULL AND d.processing_version != 0 AND d.file_status <> 'missing' ${excluded}),
     top AS (
       SELECT s.document_id, min(s.score) AS best, d.name, d.path
       FROM scored s JOIN documents d ON d.id = s.document_id
       GROUP BY s.document_id ORDER BY best, d.name, d.path LIMIT ?),
     placed AS (
       SELECT s.seq, top.best, top.name, top.path, row_number() OVER (
         PARTITION BY s.document_id ORDER BY s.score, s.position, s.seq) AS place
       FROM scored s JOIN top ON top.document_id = s.document_id)
     SELECT p.id AS passage_id, p.document_id, p.page_from, p.page_to, p.text,
       placed.best, placed.name, placed.path
     FROM placed JOIN passages p ON p.seq = placed.seq
     WHERE placed.place <= ?
     ORDER BY placed.place`,
        [
          match,
          ...(excludeIds.length > 0 ? [JSON.stringify(excludeIds)] : []),
          BigInt(limit * 2),
          BigInt(PASSAGES_PER_DOCUMENT),
        ],
      )
      .sort(
        (a, b) =>
          a.best - b.best ||
          compareDocuments({ ...a, id: a.document_id }, { ...b, id: b.document_id }),
      );
  const matches: DocumentTextMatch[] = [];
  const seen = new Set<string>();
  const fallback = new Map<string, ReturnType<typeof ranked>[number]>();
  const phrase = phraseTerm(query);
  const pushMatch = (
    row: ReturnType<typeof ranked>[number],
    excerpt: string,
    highlights: DocumentTextMatch["highlights"],
  ) => {
    seen.add(row.document_id);
    fallback.delete(row.document_id);
    matches.push({
      documentId: row.document_id,
      passageId: row.passage_id,
      pageFrom: row.page_from,
      pageTo: row.page_to,
      excerpt,
      highlights,
      atMs: null,
    });
  };
  const augmentedTextOf = (row: ReturnType<typeof ranked>[number]): string | undefined => {
    if (!pageTexts) return undefined;
    const doc = db.get<{ kind: string; content_hash: string | null; speakers: string | null }>(
      "SELECT kind, content_hash, speakers FROM documents WHERE id = ? AND deleted_at IS NULL",
      [row.document_id],
    );
    if (!doc?.content_hash) return undefined;
    if (doc.kind === "transcript" && doc.speakers !== null) {
      const speakers = transcriptPassageSpeakerNames(
        pageTexts(row.document_id, doc.content_hash, row.page_from, row.page_to),
        doc.speakers,
      );
      return speakers ? `${row.text} ${speakers}` : undefined;
    }
    if (doc.kind === "xlsx") {
      const units = pageTexts(row.document_id, doc.content_hash, row.page_from, row.page_to);
      if (!units.some((unit) => unit.kind === "rows" && unit.label?.worked !== undefined)) {
        return undefined;
      }
      return workedIndexText(row.text, row.text, units, 0);
    }
    return undefined;
  };
  const add = (row: ReturnType<typeof ranked>[number], words: string[][]) => {
    if (matches.length === limit || seen.has(row.document_id)) return;
    if (!holdsNumbers(row.text, words)) {
      const augmented = augmentedTextOf(row);
      if (!augmented || !holdsNumbers(augmented, words)) return;
    }
    const { excerpt, highlights } = excerptOf(row.text, words);
    if (highlights.length === 0) {
      if (!fallback.has(row.document_id)) fallback.set(row.document_id, row);
      return;
    }
    pushMatch(row, excerpt, highlights);
  };
  if (phrase) for (const row of ranked(termQuery(phrase))) add(row, [phrase]);
  if (matches.length < limit) {
    for (const row of ranked(terms.map(termQuery).join(" AND "))) add(row, terms);
  }
  for (const row of fallback.values()) {
    if (matches.length >= limit) break;
    if (seen.has(row.document_id)) continue;
    const { excerpt } = excerptOf(row.text, []);
    pushMatch(row, excerpt, []);
  }
  return matches;
}
