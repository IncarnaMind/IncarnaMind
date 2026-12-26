import type { Database } from "../storage";
import { insertPagesFast, insertPassagesFast } from "./fastInsert";
import { keywordText } from "./keywords";
import type { PageText } from "./passages";
import type { ProcessedPassage, ProcessingJob, ProcessingResult } from "./processing";
import { softDeleteStaged } from "./stagedCleanup";
import { transcriptPassageSpeakers } from "./transcriptSearch";

export {
  cleanupStagedOnClose,
  clearStaged,
  failStaged,
  handleStagedFailure,
  purgeStagedBeforeRemove,
  softDeleteStaged,
} from "./stagedCleanup";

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

const yieldMacrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function withStagedSpeakers(
  slice: readonly ProcessedPassage[],
  pages: readonly PageText[],
  speakersJson: string | null,
): readonly ProcessedPassage[] {
  if (speakersJson === null || slice.length === 0) return slice;
  const extras = transcriptPassageSpeakers(
    pages,
    speakersJson,
    slice.map((passage, at) => ({ seq: at, page_from: passage.pageFrom, page_to: passage.pageTo })),
  );
  if (extras.size === 0) return slice;
  const append = (base: string, extra: string) => (base ? `${base} ${extra}` : extra);
  return slice.map((passage, at) => {
    const raw = extras.get(at);
    if (!raw) return passage;
    const extra = keywordText(raw);
    return extra
      ? {
          ...passage,
          keywords: append(passage.keywords, extra),
          ownKeywords: append(passage.ownKeywords, extra),
        }
      : passage;
  });
}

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
  const active = new Map<
    string,
    { token: symbol; contentHash: string; speakersChanged: boolean }
  >();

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
            `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL, embedding_b = NULL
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
    /** The version being recorded in parts, if one is. */
    recording: (documentId: string): string | undefined => active.get(documentId)?.contentHash,

    /** Marks that Transcript speakers changed while staging is under way so finalize repairs FTS. */
    markSpeakersChanged(documentId: string): void {
      const current = active.get(documentId);
      if (current) current.speakersChanged = true;
    },

    cancel(documentId: string): string | undefined {
      const current = active.get(documentId);
      active.delete(documentId);
      return current?.contentHash;
    },

    cancelAll(): void {
      active.clear();
    },

    start(
      job: ProcessingJob,
      result: ReadyResult,
      finalize: (stagedSpeakers: string | null, speakersChanged: boolean) => void,
    ): void {
      const token = Symbol(job.documentId);
      const entry = { token, contentHash: result.contentHash, speakersChanged: false };
      active.set(job.documentId, entry);
      const alive = () =>
        !deps.isClosed() &&
        active.get(job.documentId)?.token === token &&
        deps.isStillStaging(job.documentId);

      void (async () => {
        try {
          if (!alive()) return;
          const versionMoment = deps.versionAt(job.documentId);
          // Mark `processing_version = 0` atomically before inserting any chunk so searches,
          // checks, and crash recovery recognize partial rows as unfinalized staging (#231).
          const stagedSpeakers = deps.db.transaction(() => {
            softDeleteStaged(deps.db, deps.now, job.documentId, result.contentHash);
            deps.db.run(
              "UPDATE documents SET processing_version = 0 WHERE id = ? AND status = 'extracting' AND deleted_at IS NULL",
              [job.documentId],
            );
            const doc = deps.db.get<{ kind: string; speakers: string | null }>(
              "SELECT kind, speakers FROM documents WHERE id = ? AND deleted_at IS NULL",
              [job.documentId],
            );
            return doc?.kind === "transcript" ? doc.speakers : null;
          });

          for (let i = 0; i < result.passages.length; i += BULK_PASSAGE_CHUNK) {
            if (!alive()) {
              if (!deps.isClosed()) await cleanupInChunks(job.documentId, result.contentHash);
              return;
            }
            const slice = withStagedSpeakers(
              result.passages.slice(i, i + BULK_PASSAGE_CHUNK),
              result.pages,
              stagedSpeakers,
            );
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
          finalize(stagedSpeakers, entry.speakersChanged);
        } catch (error) {
          if (active.get(job.documentId)?.token === token) active.delete(job.documentId);
          if (!deps.isClosed()) deps.onFailed(job.documentId, result.contentHash, error);
        }
      })();
    },
  };
}
