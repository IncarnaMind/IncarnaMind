import type { Database } from "../storage";
import { keywordText } from "./keywords";
import { ownKeywordText } from "./ownText";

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
    const passages = db.all<{ seq: number; position: number; text: string }>(
      "SELECT seq, position, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
      [id],
    );
    for (let at = 0; at < passages.length; at += 1) {
      const passage = passages[at];
      if (!passage) continue;
      db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      db.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      const pre = keywords?.get(passage.position);
      if (pre) {
        index(passage.seq, pre.keywords, pre.ownKeywords);
      } else {
        const full = keywordText(passage.text);
        index(passage.seq, full, ownKeywordText(passages[at - 1]?.text, passage.text, full));
      }
    }
  }

  return { index, reindexPassages };
}
