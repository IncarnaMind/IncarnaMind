import type { Database } from "../storage";
import { unsavedReason } from "../unsavedChanges";

function stagedHashesOf(db: Database, documentId: string, contentHash?: string): string[] {
  if (contentHash !== undefined) return [contentHash];
  const fromPassages = db
    .all<{ content_hash: string }>(
      "SELECT DISTINCT content_hash FROM passages WHERE document_id = ? AND deleted_at IS NULL AND content_hash IS NOT NULL",
      [documentId],
    )
    .map((row) => row.content_hash);
  // Live Pages with no fingerprint or retained-version record belong to an unfinished staging
  // (e.g. a prior crash that stopped after retiring staged Passages), never a published version.
  const unpublishedPages = db
    .all<{ content_hash: string }>(
      `SELECT DISTINCT dp.content_hash FROM document_pages dp
       WHERE dp.document_id = ? AND dp.deleted_at IS NULL AND dp.content_hash IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM text_fingerprints f
           WHERE f.document_id = dp.document_id AND f.content_hash = dp.content_hash AND f.deleted_at IS NULL
         )
         AND NOT EXISTS (
           SELECT 1 FROM retained_versions rv
           WHERE rv.document_id = dp.document_id AND rv.content_hash = dp.content_hash AND rv.deleted_at IS NULL
         )`,
      [documentId],
    )
    .map((row) => row.content_hash);
  const found = [...new Set([...fromPassages, ...unpublishedPages])];
  if (found.length > 0) return found;
  const current = db.get<{ content_hash: string | null }>(
    "SELECT content_hash FROM documents WHERE id = ? AND content_hash IS NOT NULL",
    [documentId],
  )?.content_hash;
  return current ? [current] : [];
}

/**
 * Soft-deletes any partial Passages and Pages left by an aborted or interrupted staging of
 * `documentId`, scoped strictly to the staged content hash(es) so prior cited versions stay intact.
 * Soft-deleting `passages` fires `passages_fts_soft_delete` and `passages_own_fts_soft_delete`.
 */
export function softDeleteStaged(
  db: Database,
  now: () => string,
  documentId: string,
  contentHash?: string,
): string[] {
  const hashes = stagedHashesOf(db, documentId, contentHash);
  const at = now();
  db.run(
    `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL, embedding_b = NULL
     WHERE document_id = ? AND deleted_at IS NULL`,
    [at, at, documentId],
  );
  if (hashes.length > 0) {
    db.run(
      `UPDATE document_pages SET deleted_at = ?, updated_at = ?
       WHERE document_id = ? AND content_hash IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
      [at, at, documentId, JSON.stringify(hashes)],
    );
  }
  return hashes;
}

/** Soft-deletes any staged rows for `documentId`, drops staged fingerprints, and clears its `processing_version = 0` marker atomically. */
export function clearStaged(
  db: Database,
  now: () => string,
  documentId: string,
  forget?: (version: { documentId: string; contentHash: string }) => void,
  contentHash?: string,
): void {
  const hashes = db.transaction(() => {
    const retired = softDeleteStaged(db, now, documentId, contentHash);
    for (const hash of retired) {
      db.run("DELETE FROM text_fingerprints WHERE document_id = ? AND content_hash = ?", [
        documentId,
        hash,
      ]);
    }
    db.run("UPDATE documents SET processing_version = 1 WHERE id = ? AND processing_version = 0", [
      documentId,
    ]);
    return retired;
  });
  for (const hash of hashes) forget?.({ documentId, contentHash: hash });
}

/** Handles a chunked-staging error: cleans up only while staging still owns the Document, otherwise logs post-commit context. */
export function handleStagedFailure(
  deps: {
    db: Database;
    now: () => string;
    forget: (version: { documentId: string; contentHash: string }) => void;
    announce: (documentId: string) => void;
    reportError: (error: unknown) => void;
    refuse: (documentId: string, error: unknown) => void;
  },
  documentId: string,
  contentHash: string,
  error: unknown,
): void {
  let failed: ReturnType<typeof failStaged>;
  try {
    failed = failStaged(deps.db, deps.now, documentId, contentHash);
  } catch (again) {
    if (unsavedReason(again) === "other") deps.reportError(again);
    deps.refuse(documentId, error);
    return;
  }
  const { owned, markedFailed } = failed;
  if (owned) {
    deps.forget({ documentId, contentHash });
    if (markedFailed && unsavedReason(error) !== "other") {
      deps.refuse(documentId, error);
      return;
    }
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
export function purgeStagedBeforeRemove(
  db: Database,
  idListJson: string,
  forget?: (version: { documentId: string; contentHash: string }) => void,
): void {
  const staged = db.all<{ id: string }>(
    `SELECT id FROM documents
     WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND processing_version = 0`,
    [idListJson],
  );
  for (const { id } of staged) {
    const hashes = stagedHashesOf(db, id);
    db.run("DELETE FROM passages WHERE document_id = ?", [id]);
    for (const hash of hashes) {
      db.run("DELETE FROM document_pages WHERE document_id = ? AND content_hash = ?", [id, hash]);
      db.run("DELETE FROM text_fingerprints WHERE document_id = ? AND content_hash = ?", [
        id,
        hash,
      ]);
      forget?.({ documentId: id, contentHash: hash });
    }
    db.run(
      "UPDATE documents SET status = 'queued', processing_version = 1 WHERE id = ? AND processing_version = 0",
      [id],
    );
  }
}

/** Cleans up any Documents still mid-staging on graceful close before resetting them to queued. */
export function cleanupStagedOnClose(
  db: Database,
  now: () => string,
  forget?: (version: { documentId: string; contentHash: string }) => void,
): void {
  const rows = db.all<{ id: string }>(
    "SELECT id FROM documents WHERE deleted_at IS NULL AND processing_version = 0",
  );
  for (const row of rows) clearStaged(db, now, row.id, forget);
}
