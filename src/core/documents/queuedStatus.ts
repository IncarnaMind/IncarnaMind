import type { Database } from "../storage";

/** Writes a Document as queued, whatever failed before forgotten. False if it was so already. */
export function writeQueued(db: Database, now: () => string, documentId: string): boolean {
  const written = db.get(
    `UPDATE documents SET status = 'queued', failure_reason = NULL, failure_message = NULL,
       updated_at = ?
     WHERE id = ? AND deleted_at IS NULL AND (status <> 'queued' OR failure_reason IS NOT NULL)
     RETURNING id`,
    [now(), documentId],
  );
  return written !== undefined;
}
