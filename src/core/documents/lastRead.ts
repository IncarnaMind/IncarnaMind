import type { Database } from "../storage/database";

/** When the text of a Document's version was last read; null where none is kept. */
export const lastReadAt = (db: Database, documentId: string, contentHash: string): string | null =>
  db.get<{ at: string | null }>(
    `SELECT MAX(updated_at) AS at FROM document_pages
     WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
    [documentId, contentHash],
  )?.at ?? null;
