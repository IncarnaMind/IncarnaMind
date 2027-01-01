import type { Database } from "../../storage";

/** The scans and pictures waiting to be read whose stored text came from another reader. */
export const waitingFromAnotherReader = (db: Database, reader: string): string[] =>
  db
    .all<{ document_id: string }>(
      `SELECT DISTINCT dp.document_id FROM documents d
       JOIN document_pages dp ON dp.document_id = d.id AND dp.content_hash = d.content_hash
       WHERE d.deleted_at IS NULL AND d.kind IN ('pdf', 'image') AND d.status IN ('queued', 'extracting')
         AND dp.deleted_at IS NULL AND json_extract(dp.label, '$.scan.reader') != ?`,
      [reader],
    )
    .map((each) => each.document_id);
