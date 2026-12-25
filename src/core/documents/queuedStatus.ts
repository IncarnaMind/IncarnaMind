import type { Database } from "../storage";
import { stoppedOnce } from "./libraryHelpers";
import { STOPPED_MESSAGE } from "./openings";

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

/**
 * A Document found still being read at the start: the app stopped meanwhile. It is read again by
 * itself once, alone, so that a second stop names the file at fault (#5195): that one could stop
 * the app at every start, so it waits for Retry, a version `indexed` before still in use. A stop
 * while another job had the file open counts too (`openings`).
 */
export function readOnceMore(
  db: Database,
  now: () => string,
  row: { id: string; status: string; failure_reason: string | null; openings: number },
  indexed: string | null,
): boolean {
  const again = row.openings < 2 && !stoppedOnce(row.status, row.failure_reason);
  row.status = again ? "queued" : (indexed ?? "failed");
  row.failure_reason = "app-stopped";
  db.run(
    `UPDATE documents SET status = ?, failure_reason = ?, failure_message = ?, updated_at = ?
     WHERE id = ?`,
    [row.status, row.failure_reason, STOPPED_MESSAGE, now(), row.id],
  );
  return again;
}
