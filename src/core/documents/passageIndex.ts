import type { Database } from "../storage";
import { keywordText } from "./keywords";
import { ownKeywordText } from "./ownText";
import type { PageText } from "./passages";
import { transcriptPassageSpeakers } from "./transcriptSearch";

/** What a Document's Passages are indexed by for keyword search: their words, and their own words. */
export function createPassageIndex(
  db: Database,
  pageTexts?: (
    documentId: string,
    contentHash: string,
    from: number | null,
    to: number | null,
  ) => PageText[],
) {
  /** Adds a Passage to the full and non-overlapping keyword indexes, under its `seq`. */
  const index = (seq: number, text: string, ownText: string) => {
    db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), text]);
    db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), ownText]);
  };

  function speakerExtras(
    id: string,
    passages: readonly { seq: number; page_from: number | null; page_to: number | null }[],
  ): ReadonlyMap<number, string> | undefined {
    if (!pageTexts || passages.length === 0) return undefined;
    const doc = db.get<{ kind: string; content_hash: string | null; speakers: string | null }>(
      "SELECT kind, content_hash, speakers FROM documents WHERE id = ? AND deleted_at IS NULL",
      [id],
    );
    if (doc?.kind !== "transcript" || doc.speakers === null || !doc.content_hash) return undefined;
    return transcriptPassageSpeakers(
      pageTexts(id, doc.content_hash, null, null),
      doc.speakers,
      passages,
    );
  }

  /** Live Passages of `id` for an off-thread keyword upgrade job, with Transcript speaker names. */
  function keywordJobPassages(id: string): { seq: number; text: string; extra?: string }[] {
    const passages = db.all<{
      seq: number;
      page_from: number | null;
      page_to: number | null;
      text: string;
    }>(
      "SELECT seq, page_from, page_to, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
      [id],
    );
    const extras = speakerExtras(id, passages);
    return passages.map(({ seq, text }) => {
      const extra = extras?.get(seq);
      return extra ? { seq, text, extra } : { seq, text };
    });
  }

  /**
   * Rewrites a Document's live Passages' index rows: from the words its
   * processing gave each of them, keyed by position, or else from its stored
   * text, adding Transcript speaker names when set. Run in a transaction.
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
    const extras = speakerExtras(id, passages);
    const append = (base: string, extra: string) => (base ? `${base} ${extra}` : extra);
    for (let at = 0; at < passages.length; at += 1) {
      const passage = passages[at];
      if (!passage) continue;
      db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      db.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      const pre = keywords?.get(passage.position);
      const rawExtra = extras?.get(passage.seq);
      const extra = rawExtra ? keywordText(rawExtra) : "";
      if (pre) {
        index(
          passage.seq,
          extra ? append(pre.keywords, extra) : pre.keywords,
          extra ? append(pre.ownKeywords, extra) : pre.ownKeywords,
        );
      } else {
        const full = keywordText(passage.text);
        const own = ownKeywordText(passages[at - 1]?.text, passage.text, full);
        index(passage.seq, extra ? append(full, extra) : full, extra ? append(own, extra) : own);
      }
    }
  }

  return { index, reindexPassages, keywordJobPassages };
}
