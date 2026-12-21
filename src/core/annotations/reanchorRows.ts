import type { Database } from "../storage";

/** Selects live user annotation rows needing re-anchoring after a version or reading change (#576). */
export function selectReanchorRows<Row>(
  db: Database,
  columns: string,
  from: string,
  documentId: string,
  currentHash: string,
  force: boolean,
): Row[] {
  return db.all<Row>(
    `SELECT ${columns} ${from}
     WHERE a.document_id = ? AND a.deleted_at IS NULL AND a.source = 'user'
       AND (? = 1 OR a.content_hash IS NULL OR a.content_hash <> ?
         OR (a.passage_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM passages p WHERE p.id = a.passage_id AND p.deleted_at IS NULL)))`,
    [documentId, force ? 1 : 0, currentHash],
  );
}
