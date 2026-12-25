import type { Database } from "../storage";
import { BOILERPLATE_PARAMETERS } from "./boilerplate";
import { PROCESSING_VERSION } from "./processing";

/** The version whose PDFs differ from today's in their running lines alone (#5198). */
const RUNNING_LINES_SINCE = 44;
const OTHERWISE_CURRENT_SINCE = 42;

/**
 * Takes as read by this version the PDFs that version 44 can't read otherwise: only the lines at
 * the edges of enough pages are read anew, and a page read from its picture keeps what was
 * recognised. Run at the start, before the others are queued.
 */
export function keepPdfsWithoutRunningLines(db: Database, at: string): void {
  db.run(
    `UPDATE documents SET processing_version = ?, updated_at = ?
     WHERE deleted_at IS NULL AND kind = 'pdf' AND processing_version >= ? AND processing_version < ?
       AND status IN ('ready', 'embedding', 'waiting-for-model')
       AND (page_count < ? OR NOT EXISTS (
         SELECT 1 FROM document_pages dp
         WHERE dp.document_id = documents.id AND dp.content_hash = documents.content_hash
           AND dp.deleted_at IS NULL AND json_extract(dp.label, '$.scan') IS NULL))`,
    [
      BigInt(PROCESSING_VERSION),
      at,
      BigInt(OTHERWISE_CURRENT_SINCE),
      BigInt(RUNNING_LINES_SINCE),
      BigInt(BOILERPLATE_PARAMETERS.minPages),
    ],
  );
}
