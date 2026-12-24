import type { SavedFromPage } from "../../shared/savedPages";
import type { DocumentStatus } from "../api";
import type { Database } from "../storage";

/** Each live Document that has a web address, a page's as it was last saved, with that address. */
export function savedPagesOfAll(db: Database): SavedFromPage[] {
  return db
    .all<{ id: string; status: DocumentStatus; web: string | null; found: string | null }>(
      `SELECT * FROM (
         SELECT d.id, d.status, d.created_at,
           (SELECT w.address FROM web_pages w WHERE w.document_id = d.id AND w.deleted_at IS NULL
            ORDER BY w.fetched_at DESC, w.rowid DESC LIMIT 1) AS web,
           (SELECT f.address FROM found_sources f
            WHERE f.document_id = d.id AND f.deleted_at IS NULL ORDER BY f.rowid LIMIT 1) AS found
         FROM documents d WHERE d.deleted_at IS NULL)
       WHERE web IS NOT NULL OR found IS NOT NULL ORDER BY created_at, id`,
    )
    .map(({ id, status, web, found }) => ({
      id,
      status,
      web: web === null ? null : { address: web },
      found: { address: found },
    }));
}
