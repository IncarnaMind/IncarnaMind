import type { Database } from "../storage/database";

/**
 * When the text of a Document's version was last read; null where none is kept. Reading the words in
 * its pictures afterwards leaves its own text as it was (#5038).
 */
export const lastReadAt = (db: Database, documentId: string, contentHash: string): string | null =>
  db.get<{ at: string | null }>(
    `SELECT MAX(CASE WHEN json_extract(label, '$.picturesFrom') IS NULL
                     THEN updated_at ELSE created_at END) AS at FROM document_pages
     WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
    [documentId, contentHash],
  )?.at ?? null;
