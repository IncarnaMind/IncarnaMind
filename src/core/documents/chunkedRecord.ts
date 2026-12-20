import type { Database } from "../storage";
import { insertPagesFast, insertPassagesFast } from "./fastInsert";
import type { ProcessingJob, ProcessingResult } from "./processing";

/**
 * Passages or Pages inserted per transaction when staging a large initial Document. Keeps each
 * synchronous SQLite commit + FTS batch under ~25 ms so the main process stays responsive (#231).
 */
export const BULK_PASSAGE_CHUNK = 250;

type ReadyResult = Extract<ProcessingResult, { outcome: "ready" }>;

/** Whether `result` is large enough to stage across bounded transactions instead of one commit. */
export const isLargeReadyResult = (
  result: ProcessingResult,
  early: boolean,
): result is ReadyResult =>
  !early &&
  result.outcome === "ready" &&
  (result.passages.length > BULK_PASSAGE_CHUNK || result.pages.length > BULK_PASSAGE_CHUNK);

/** Whether `documentId` already has live stored Pages (e.g. from an earlier cited version). */
export const hasLivePages = (db: Database, documentId: string): boolean =>
  db.get("SELECT 1 FROM document_pages WHERE document_id = ? AND deleted_at IS NULL LIMIT 1", [
    documentId,
  ]) !== undefined;

/** Reads stored `document_pages` rows for a Document, returning none while it is mid-staging. */
export function readStoredPages<T>(
  db: Database,
  row: { id: string; content_hash: string; processing_version: number },
): T[] {
  if (row.processing_version === 0) return [];
  return db.all<T>(
    `SELECT page, text, kind, label, anchors FROM document_pages
     WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page`,
    [row.id, row.content_hash],
  );
}

/**
 * Soft-deletes any partial Passages and Pages left by an aborted or interrupted initial staging of
 * `documentId`. Soft-deleting `passages` fires `passages_fts_soft_delete` and
 * `passages_own_fts_soft_delete` automatically.
 */
export function softDeleteStaged(
  db: Database,
  now: () => string,
  documentId: string,
  contentHash?: string,
): void {
  const at = now();
  db.run(
    `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL
     WHERE document_id = ? AND deleted_at IS NULL`,
    [at, at, documentId],
  );
  if (contentHash !== undefined) {
    db.run(
      `UPDATE document_pages SET deleted_at = ?, updated_at = ?
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
      [at, at, documentId, contentHash],
    );
  } else {
    db.run(
      `UPDATE document_pages SET deleted_at = ?, updated_at = ?
       WHERE document_id = ? AND deleted_at IS NULL`,
      [at, at, documentId],
    );
  }
}

/** Soft-deletes any staged rows for `documentId`, drops staged fingerprints, and clears its `processing_version = 0` marker. */
export function clearStaged(
  db: Database,
  now: () => string,
  documentId: string,
  forgetDocument?: (id: string) => void,
): void {
  softDeleteStaged(db, now, documentId);
  db.run("DELETE FROM text_fingerprints WHERE document_id = ?", [documentId]);
  db.run("UPDATE documents SET processing_version = 1 WHERE id = ? AND processing_version = 0", [
    documentId,
  ]);
  forgetDocument?.(documentId);
}

/** Handles a chunked-staging error: cleans up only while staging still owns the Document, otherwise logs post-commit context. */
export function handleStagedFailure(
  deps: {
    db: Database;
    now: () => string;
    forget: (version: { documentId: string; contentHash: string }) => void;
    announce: (documentId: string) => void;
    reportError: (error: unknown) => void;
  },
  documentId: string,
  contentHash: string,
  error: unknown,
): void {
  const { owned, markedFailed } = failStaged(deps.db, deps.now, documentId, contentHash);
  if (owned) {
    deps.forget({ documentId, contentHash });
    if (markedFailed) deps.announce(documentId);
  } else {
    console.error(
      `Post-commit step failed for Document ${documentId} after staging finalized.`,
      error,
    );
  }
  deps.reportError(error);
}

/** Soft-deletes staged rows for `documentId` and marks it failed only if this staging still owns it (`processing_version = 0`). */
export function failStaged(
  db: Database,
  now: () => string,
  documentId: string,
  contentHash: string,
): { owned: boolean; markedFailed: boolean } {
  return db.transaction(() => {
    const staged = db.get(
      "SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NULL AND processing_version = 0",
      [documentId],
    );
    if (!staged) return { owned: false, markedFailed: false };
    softDeleteStaged(db, now, documentId, contentHash);
    db.run("DELETE FROM text_fingerprints WHERE document_id = ? AND content_hash = ?", [
      documentId,
      contentHash,
    ]);
    const updated = db.get<{ id: string }>(
      `UPDATE documents SET status = 'failed', failure_reason = 'processing-error',
         failure_message = NULL, processing_version = 1, updated_at = ?
       WHERE id = ? AND status = 'extracting' AND processing_version = 0 AND deleted_at IS NULL RETURNING id`,
      [now(), documentId],
    );
    if (!updated) {
      db.run(
        "UPDATE documents SET processing_version = 1 WHERE id = ? AND processing_version = 0",
        [documentId],
      );
    }
    return { owned: true, markedFailed: updated !== undefined };
  });
}

/** Hard-deletes unpublished staged Passages/Pages of `processing_version = 0` Documents before soft-delete so `restore` can never resurrect partial rows (#231). */
export function purgeStagedBeforeRemove(db: Database, idListJson: string): string[] {
  const staged = db.all<{ id: string }>(
    `SELECT id FROM documents
     WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND processing_version = 0`,
    [idListJson],
  );
  if (staged.length === 0) return [];
  const ids = staged.map((row) => row.id);
  const stagedJson = JSON.stringify(ids);
  db.run("DELETE FROM passages WHERE document_id IN (SELECT value FROM json_each(?))", [
    stagedJson,
  ]);
  db.run("DELETE FROM document_pages WHERE document_id IN (SELECT value FROM json_each(?))", [
    stagedJson,
  ]);
  db.run("DELETE FROM text_fingerprints WHERE document_id IN (SELECT value FROM json_each(?))", [
    stagedJson,
  ]);
  db.run(
    `UPDATE documents SET status = 'queued', processing_version = 1
     WHERE id IN (SELECT value FROM json_each(?)) AND processing_version = 0`,
    [stagedJson],
  );
  return ids;
}

/** Cleans up any Documents still mid-staging on graceful close before resetting them to queued. */
export function cleanupStagedOnClose(
  db: Database,
  now: () => string,
  forgetDocument?: (id: string) => void,
): string[] {
  const rows = db.all<{ id: string }>(
    "SELECT id FROM documents WHERE deleted_at IS NULL AND processing_version = 0",
  );
  for (const row of rows) clearStaged(db, now, row.id, forgetDocument);
  return rows.map((row) => row.id);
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
  onDiscard: (documentId: string, contentHash: string) => void;
  onFailed: (documentId: string, contentHash: string, error: unknown) => void;
}) {
  const active = new Map<string, symbol>();

  const cleanupInChunks = async (documentId: string, contentHash: string): Promise<void> => {
    let cleaned = false;
    while (!deps.isClosed() && !active.has(documentId)) {
      const removed = deps.db.transaction(() => {
        const cleanable = deps.db.get(
          "SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NULL AND processing_version = 0",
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
          `SELECT id FROM document_pages
           WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL LIMIT ?`,
          [documentId, contentHash, BULK_PASSAGE_CHUNK],
        );
        if (pages.length > 0) {
          deps.db.run(
            `UPDATE document_pages SET deleted_at = ?, updated_at = ?
             WHERE id IN (SELECT value FROM json_each(?))`,
            [at, at, JSON.stringify(pages.map((row) => row.id))],
          );
          return pages.length;
        }
        const cleared = deps.db.get<{ id: string }>(
          "UPDATE documents SET processing_version = 1 WHERE id = ? AND deleted_at IS NULL AND processing_version = 0 RETURNING id",
          [documentId],
        );
        if (cleared) cleaned = true;
        return 0;
      });
      if (removed === 0) break;
      await yieldMacrotask();
    }
    if (cleaned && !deps.isClosed() && !active.has(documentId)) {
      deps.onDiscard(documentId, contentHash);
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
            softDeleteStaged(deps.db, deps.now, job.documentId, result.contentHash);
            deps.db.run(
              "UPDATE documents SET processing_version = 0 WHERE id = ? AND status = 'extracting' AND deleted_at IS NULL",
              [job.documentId],
            );
          });

          for (let i = 0; i < result.passages.length; i += BULK_PASSAGE_CHUNK) {
            if (!alive()) {
              if (!deps.isClosed()) await cleanupInChunks(job.documentId, result.contentHash);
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
              if (!deps.isClosed()) await cleanupInChunks(job.documentId, result.contentHash);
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
            if (!deps.isClosed()) await cleanupInChunks(job.documentId, result.contentHash);
            return;
          }
          active.delete(job.documentId);
          finalize();
        } catch (error) {
          if (active.get(job.documentId) === token) active.delete(job.documentId);
          if (!deps.isClosed()) deps.onFailed(job.documentId, result.contentHash, error);
        }
      })();
    },
  };
}
