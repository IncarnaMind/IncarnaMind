import { randomUUID } from "node:crypto";
import type { UnitText } from "../../shared/units";
import type { Database } from "../storage";
import type { ProcessedPassage, ProcessingJob, ProcessingResult } from "./processing";
import { withBulkPassageInsert } from "./searchCatalog";

/** Passages or Pages written per SQLite transaction during chunked large-Document ingest. */
export const BULK_PASSAGE_CHUNK = 250;

const BULK_TRIGGER_MIN = 16;

type ReadyResult = Extract<ProcessingResult, { outcome: "ready" }>;

/**
 * Inserts Passages using explicit monotonic `seq` values (`db.run` without `RETURNING seq`) and
 * pauses the per-row `_sdv_ins_passages` stamp trigger during multi-Passage writes so large
 * Documents avoid thousands of trigger updates (#231). Caller holds the transaction.
 */
export function insertPassagesFast(
  db: Database,
  index: (seq: number, keywords: string, ownKeywords: string) => void,
  now: () => string,
  documentId: string,
  contentHash: string,
  passages: readonly ProcessedPassage[],
): void {
  if (passages.length === 0) return;
  const at = now();
  let nextSeq =
    Number(
      db.get<{ seq: number | bigint }>("SELECT coalesce(max(seq), 0) AS seq FROM passages")?.seq ??
        0,
    ) + 1;
  const writeRows = () => {
    for (const passage of passages) {
      const seq = nextSeq;
      nextSeq += 1;
      db.run(
        `INSERT INTO passages (seq, id, document_id, content_hash, position, page_from, page_to,
           window_from, window_to, text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          BigInt(seq),
          randomUUID(),
          documentId,
          contentHash,
          BigInt(passage.position),
          passage.pageFrom === null ? null : BigInt(passage.pageFrom),
          passage.pageTo === null ? null : BigInt(passage.pageTo),
          BigInt(passage.windowFrom),
          BigInt(passage.windowTo),
          passage.text,
          at,
          at,
        ],
      );
      index(seq, passage.keywords, passage.ownKeywords);
    }
  };
  if (passages.length >= BULK_TRIGGER_MIN) withBulkPassageInsert(db, writeRows);
  else writeRows();
}

/** Inserts a slice of Pages inside the caller's transaction. */
export function insertPagesFast(
  db: Database,
  now: () => string,
  documentId: string,
  contentHash: string,
  pages: readonly UnitText[],
  versionAt: string,
): void {
  if (pages.length === 0) return;
  const at = now();
  for (const { page, text, kind, label, anchors, scaleMarker } of pages) {
    db.run(
      `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors,
         scale_marker, text, created_at, updated_at, version_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        documentId,
        contentHash,
        page === null ? null : BigInt(page),
        kind ?? "page",
        label ? JSON.stringify(label) : null,
        anchors && anchors.length > 0 ? JSON.stringify(anchors) : null,
        scaleMarker ?? "",
        text,
        at,
        at,
        versionAt,
      ],
    );
  }
}

/**
 * Soft-deletes any partial Passages and Pages left by an aborted or interrupted initial staging of
 * `documentId`. Soft-deleting `passages` fires `passages_fts_soft_delete` and
 * `passages_own_fts_soft_delete` automatically.
 */
export function softDeleteStaged(db: Database, now: () => string, documentId: string): void {
  const at = now();
  db.run(
    `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL
     WHERE document_id = ? AND deleted_at IS NULL`,
    [at, at, documentId],
  );
  db.run(
    `UPDATE document_pages SET deleted_at = ?, updated_at = ?
     WHERE document_id = ? AND deleted_at IS NULL`,
    [at, at, documentId],
  );
}

/** Cleans up any Documents still mid-staging on graceful close before resetting them to queued. */
export function cleanupStagedOnClose(db: Database, now: () => string): void {
  const rows = db.all<{ id: string }>(
    "SELECT id FROM documents WHERE deleted_at IS NULL AND status = 'extracting' AND processing_version = 0",
  );
  for (const row of rows) softDeleteStaged(db, now, row.id);
  if (rows.length > 0) {
    db.run(
      "UPDATE documents SET processing_version = 1 WHERE deleted_at IS NULL AND status = 'extracting' AND processing_version = 0",
    );
  }
}

const yieldMacrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Stages Passages and Pages of a large initial Document (`processing_version = 0`) in bounded
 * `BULK_PASSAGE_CHUNK` transactions with macrotask yields between chunks, then runs `finalize`
 * in one small atomic transaction so no single main-thread write stalls the window (#231).
 */
export function createChunkedRecorder(deps: {
  db: Database;
  now: () => string;
  index: (seq: number, keywords: string, ownKeywords: string) => void;
  isClosed: () => boolean;
  isStillStaging: (documentId: string) => boolean;
  versionAt: (documentId: string) => string;
  onError: (error: unknown) => void;
}) {
  const active = new Map<string, symbol>();

  const cleanupInChunks = async (documentId: string): Promise<void> => {
    while (!deps.isClosed() && !active.has(documentId)) {
      const removed = deps.db.transaction(() => {
        const cleanable = deps.db.get(
          "SELECT 1 FROM documents WHERE id = ? AND (deleted_at IS NOT NULL OR processing_version = 0)",
          [documentId],
        );
        if (!cleanable) return 0;
        const at = deps.now();
        const batch = deps.db.all<{ seq: number }>(
          "SELECT seq FROM passages WHERE document_id = ? AND deleted_at IS NULL LIMIT ?",
          [documentId, BULK_PASSAGE_CHUNK],
        );
        if (batch.length > 0) {
          deps.db.run(
            `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL
             WHERE seq IN (SELECT value FROM json_each(?))`,
            [at, at, JSON.stringify(batch.map((row) => row.seq))],
          );
          return batch.length;
        }
        const pages = deps.db.all<{ id: string }>(
          "SELECT id FROM document_pages WHERE document_id = ? AND deleted_at IS NULL LIMIT ?",
          [documentId, BULK_PASSAGE_CHUNK],
        );
        if (pages.length > 0) {
          deps.db.run(
            `UPDATE document_pages SET deleted_at = ?, updated_at = ?
             WHERE id IN (SELECT value FROM json_each(?))`,
            [at, at, JSON.stringify(pages.map((row) => row.id))],
          );
          return pages.length;
        }
        return 0;
      });
      if (removed === 0) break;
      await yieldMacrotask();
    }
  };

  return {
    cancel(documentId: string): void {
      active.delete(documentId);
    },

    cancelAll(): void {
      active.clear();
    },

    start(job: ProcessingJob, result: ReadyResult, finalize: () => void): void {
      const token = Symbol(job.documentId);
      active.set(job.documentId, token);
      const alive = () =>
        !deps.isClosed() &&
        active.get(job.documentId) === token &&
        deps.isStillStaging(job.documentId);

      void (async () => {
        try {
          if (!alive()) return;
          const versionMoment = deps.versionAt(job.documentId);
          // Mark `processing_version = 0` atomically before inserting any chunk so searches,
          // checks, and crash recovery recognize partial rows as unfinalized staging (#231).
          deps.db.transaction(() => {
            softDeleteStaged(deps.db, deps.now, job.documentId);
            deps.db.run(
              "UPDATE documents SET processing_version = 0 WHERE id = ? AND status = 'extracting' AND deleted_at IS NULL",
              [job.documentId],
            );
          });

          for (let i = 0; i < result.passages.length; i += BULK_PASSAGE_CHUNK) {
            if (!alive()) {
              if (!deps.isClosed()) await cleanupInChunks(job.documentId);
              return;
            }
            const slice = result.passages.slice(i, i + BULK_PASSAGE_CHUNK);
            deps.db.transaction(() =>
              insertPassagesFast(
                deps.db,
                deps.index,
                deps.now,
                job.documentId,
                result.contentHash,
                slice,
              ),
            );
            await yieldMacrotask();
          }

          for (let i = 0; i < result.pages.length; i += BULK_PASSAGE_CHUNK) {
            if (!alive()) {
              if (!deps.isClosed()) await cleanupInChunks(job.documentId);
              return;
            }
            const slice = result.pages.slice(i, i + BULK_PASSAGE_CHUNK);
            deps.db.transaction(() =>
              insertPagesFast(
                deps.db,
                deps.now,
                job.documentId,
                result.contentHash,
                slice,
                versionMoment,
              ),
            );
            await yieldMacrotask();
          }

          if (!alive()) {
            if (!deps.isClosed()) await cleanupInChunks(job.documentId);
            return;
          }
          active.delete(job.documentId);
          finalize();
        } catch (error) {
          if (active.get(job.documentId) === token) active.delete(job.documentId);
          if (!deps.isClosed()) deps.onError(error);
        }
      })();
    },
  };
}
