import type { Database } from "../storage";
import { PROCESSING_VERSION } from "./processing";

/** The version since which a PDF's own text is read otherwise, not its recognised pages (#5198). */
const OWN_TEXT_SINCE = 44;
const OTHERWISE_CURRENT_SINCE = 42;

/**
 * Takes as read by this version the PDFs whose every page was read from its picture: they keep what
 * was recognised. Run at the start, before the others are queued.
 */
export function keepScannedPdfs(db: Database, at: string): void {
  db.run(
    `UPDATE documents SET processing_version = ?, updated_at = ?
     WHERE deleted_at IS NULL AND kind = 'pdf' AND processing_version >= ? AND processing_version < ?
       AND status IN ('ready', 'embedding', 'waiting-for-model')
       AND NOT EXISTS (
         SELECT 1 FROM document_pages dp
         WHERE dp.document_id = documents.id AND dp.content_hash = documents.content_hash
           AND dp.deleted_at IS NULL AND json_extract(dp.label, '$.scan') IS NULL)`,
    [BigInt(PROCESSING_VERSION), at, BigInt(OTHERWISE_CURRENT_SINCE), BigInt(OWN_TEXT_SINCE)],
  );
}
