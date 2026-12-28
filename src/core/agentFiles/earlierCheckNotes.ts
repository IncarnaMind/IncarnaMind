import { FILE_CHECK_PREFIX } from "../../shared/fileCheckTarget";
import type { Database } from "../storage";

/**
 * The Note a version of the Document was checked in before checks were kept with the file (#4170):
 * still that version's result; null when it has none.
 */
export function checkNoteOfVersion(
  db: Database,
  documentId: string,
  contentHash: string,
): string | null {
  const row = db.get<{ mind_id: string }>(
    `SELECT v.mind_id FROM agent_file_versions v JOIN agent_files f ON f.id = v.file_id
     WHERE f.document_id = ? AND v.content_hash = ? AND v.mind_id IS NOT NULL
       AND v.mind_id NOT LIKE ? AND v.deleted_at IS NULL AND f.deleted_at IS NULL
     ORDER BY v.number DESC LIMIT 1`,
    [documentId, contentHash, `${FILE_CHECK_PREFIX}%`],
  );
  return row?.mind_id ?? null;
}

/** Legacy check Notes attached to any of `documentIds` before checks moved onto `file_checks`. */
export function checkNotesOfDocuments(db: Database, documentIds: readonly string[]): string[] {
  if (documentIds.length === 0) return [];
  return db
    .all<{ mind_id: string }>(
      `SELECT DISTINCT v.mind_id FROM agent_file_versions v JOIN agent_files f ON f.id = v.file_id
       WHERE f.document_id IN (SELECT value FROM json_each(?)) AND v.mind_id IS NOT NULL
         AND v.mind_id NOT LIKE ? AND v.deleted_at IS NULL AND f.deleted_at IS NULL`,
      [JSON.stringify(documentIds), `${FILE_CHECK_PREFIX}%`],
    )
    .map((row) => row.mind_id);
}
