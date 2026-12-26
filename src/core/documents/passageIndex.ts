import type { UnitKind, UnitLabel } from "../../shared/units";
import type { Database } from "../storage";
import { withOwnKeywords } from "./ownText";
import type { PageText } from "./passages";

/**
 * A Document version's rows Units when any of them holds worked-out formula values (`label.worked`);
 * empty otherwise so non-worked Documents pay no extra page read.
 */
export function workedUnitsOf(db: Database, documentId: string, contentHash?: string): PageText[] {
  const hash =
    contentHash ??
    db.get<{ content_hash: string }>("SELECT content_hash FROM documents WHERE id = ?", [
      documentId,
    ])?.content_hash;
  if (!hash) return [];
  const hasWorked =
    db.get(
      `SELECT 1 FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL
         AND kind = 'rows' AND json_extract(label, '$.worked') IS NOT NULL
       LIMIT 1`,
      [documentId, hash],
    ) !== undefined;
  if (!hasWorked) return [];
  return db
    .all<{ page: number | null; text: string; kind: string; label: string | null }>(
      `SELECT page, text, kind, label FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND kind = 'rows'
       ORDER BY page`,
      [documentId, hash],
    )
    .map((row) => ({
      page: row.page,
      text: row.text,
      kind: row.kind as UnitKind,
      label: row.label ? (JSON.parse(row.label) as UnitLabel) : null,
      anchors: null,
    }));
}

/** What a Document's Passages are indexed by for keyword search: their words, and their own words. */
export function createPassageIndex(db: Database) {
  /** Adds a Passage to the full and non-overlapping keyword indexes, under its `seq`. */
  const index = (seq: number, text: string, ownText: string) => {
    db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), text]);
    db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), ownText]);
  };

  /**
   * Rewrites a Document's live Passages' index rows: from the words its
   * processing gave each of them, keyed by position, or else from its stored
   * text. Run in a transaction.
   */
  function reindexPassages(
    id: string,
    keywords?: ReadonlyMap<number, { keywords: string; ownKeywords: string }>,
  ): void {
    const passages = db.all<{
      seq: number;
      position: number;
      page_from: number | null;
      page_to: number | null;
      text: string;
    }>(
      "SELECT seq, position, page_from, page_to, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
      [id],
    );
    const built = keywords
      ? null
      : withOwnKeywords(
          passages.map((each) => ({
            ...each,
            pageFrom: each.page_from,
            pageTo: each.page_to,
          })),
          workedUnitsOf(db, id),
        );
    for (let at = 0; at < passages.length; at += 1) {
      const passage = passages[at];
      if (!passage) continue;
      db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      db.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      const pre = keywords?.get(passage.position) ?? built?.[at];
      if (pre) index(passage.seq, pre.keywords, pre.ownKeywords);
    }
  }

  return { index, reindexPassages };
}

/** Builds a `KeywordsJob` payload for a Document's live Passages, including worked rows Units for workbooks. */
export function keywordJobFor(
  db: Database,
  row: { id: string; kind: string; content_hash: string | null },
) {
  const passages = db
    .all<{ seq: number; text: string; page_from: number | null; page_to: number | null }>(
      `SELECT seq, text, page_from, page_to FROM passages
       WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
      [row.id],
    )
    .map(({ seq, text, page_from, page_to }) => ({
      seq,
      text,
      pageFrom: page_from,
      pageTo: page_to,
    }));
  if (passages.length === 0) return null;
  const units = row.kind === "xlsx" ? workedUnitsOf(db, row.id, row.content_hash ?? undefined) : [];
  return {
    task: "keywords" as const,
    documentId: row.id,
    contentHash: row.content_hash ?? "",
    passages,
    ...(units.length > 0 && { units }),
  };
}
