import type { UnitKind, UnitLabel } from "../../shared/units";
import type { Database } from "../storage";
import { keywordText } from "./keywords";
import { KEYWORDS_INDEX_VERSION } from "./ownIndexVersion";
import { withOwnKeywords } from "./ownText";
import type { PageText } from "./passages";
import type { KeywordsJob } from "./processing";
import { transcriptPassageSpeakers } from "./transcriptSearch";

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
export function createPassageIndex(
  db: Database,
  pageTexts?: (
    documentId: string,
    contentHash: string,
    from: number | null,
    to: number | null,
  ) => readonly PageText[],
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

  /** Builds a `KeywordsJob` payload for a Document's live Passages, with speaker names and worked rows Units. */
  function keywordJob(row: { id: string; kind: string; content_hash: string | null }) {
    const rows = db.all<{
      seq: number;
      page_from: number | null;
      page_to: number | null;
      text: string;
    }>(
      "SELECT seq, page_from, page_to, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
      [row.id],
    );
    if (rows.length === 0) return null;
    const extras = speakerExtras(row.id, rows);
    const passages = rows.map(({ seq, text, page_from, page_to }) => {
      const extra = extras?.get(seq);
      return {
        seq,
        text,
        pageFrom: page_from,
        pageTo: page_to,
        ...(extra ? { extra } : {}),
      };
    });
    const units =
      row.kind === "xlsx" ? workedUnitsOf(db, row.id, row.content_hash ?? undefined) : [];
    return {
      task: "keywords" as const,
      documentId: row.id,
      contentHash: row.content_hash ?? "",
      passages,
      ...(units.length > 0 && { units }),
    };
  }

  /**
   * Rewrites a Document's live Passages' index rows: from the words its
   * processing gave each of them, keyed by position, or else from its stored
   * text (with worked-out workbook values), adding Transcript speaker names when set.
   * Run in a transaction.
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
    const extras = speakerExtras(id, passages);
    const append = (base: string, extra: string) => (base ? `${base} ${extra}` : extra);
    for (let at = 0; at < passages.length; at += 1) {
      const passage = passages[at];
      if (!passage) continue;
      db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      db.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(passage.seq)]);
      const pre = keywords?.get(passage.position) ?? built?.[at];
      if (!pre) continue;
      const rawExtra = extras?.get(passage.seq);
      const extra = rawExtra ? keywordText(rawExtra) : "";
      index(
        passage.seq,
        extra ? append(pre.keywords, extra) : pre.keywords,
        extra ? append(pre.ownKeywords, extra) : pre.ownKeywords,
      );
    }
  }

  return { index, reindexPassages, keywordJob };
}

/**
 * Queues off-thread keyword upgrades one Document at a time; a request arriving while a run is
 * already active triggers one rescan when the current queue drains so newly stale Documents are
 * not stranded until restart without looping on rows that cannot upgrade.
 */
export function createKeywordUpgrader<
  Row extends { id: string; kind: string; content_hash: string | null; keywords_version: number },
>(deps: {
  db: Database;
  isClosed: () => boolean;
  find: (id: string) => Row | undefined;
  keywordJob: (row: Row) => KeywordsJob | null;
  enqueue: (job: KeywordsJob) => void;
}) {
  let next: (() => void) | null = null;
  let again = false;

  const stop = () => {
    again = false;
    next = null;
  };

  const start = () => {
    if (deps.isClosed()) return;
    if (next) {
      again = true;
      return;
    }
    const queue = deps.db
      .all<{ id: string }>(
        `SELECT id FROM documents d
         WHERE d.deleted_at IS NULL
           AND d.keywords_version < ?
           AND d.status IN ('ready', 'embedding', 'waiting-for-model')
           AND EXISTS (SELECT 1 FROM passages p
                       WHERE p.document_id = d.id AND p.deleted_at IS NULL)
         ORDER BY d.created_at, d.rowid`,
        [BigInt(KEYWORDS_INDEX_VERSION)],
      )
      .map((row) => row.id);
    const step = () => {
      for (;;) {
        if (deps.isClosed()) {
          stop();
          return;
        }
        const id = queue.shift();
        if (id === undefined) {
          next = null;
          if (again) {
            again = false;
            start();
          }
          return;
        }
        const row = deps.find(id);
        if (!row || row.keywords_version >= KEYWORDS_INDEX_VERSION) continue;
        const job = deps.keywordJob(row);
        if (!job) continue;
        deps.enqueue(job);
        return;
      }
    };
    next = step;
    step();
  };

  return { start, advance: () => next?.(), stop };
}
