import { pictureTextOf } from "../../../shared/pictureText";
import type { Database } from "../../storage/database";

/** The words read from the pictures of one page, slide or section of a Document, and when. */
export interface PicturesRead {
  documentId: string;
  readAt: string;
  text: string;
}

/**
 * What was read from the pictures of the Documents as they are now after `since`, of `documentIds`
 * or of all. A Document read again keeps the words of its pictures, which aren't new for it.
 */
export const picturesReadSince = (
  db: Database,
  documentIds: readonly string[] | null,
  since: string,
): PicturesRead[] => {
  // Asked on every change to a Note: no page is looked at unless a pictured Document changed.
  const changed = db.all<{ id: string }>(
    `SELECT id FROM documents
     WHERE deleted_at IS NULL AND pictures_read IS NOT NULL AND updated_at > ?
       ${documentIds ? "AND id IN (SELECT value FROM json_each(?))" : ""}`,
    [since, ...(documentIds ? [JSON.stringify(documentIds)] : [])],
  );
  if (changed.length === 0) return [];
  return db
    .all<{ document_id: string; updated_at: string; text: string; pictures_from: number }>(
      `SELECT p.document_id, p.updated_at, p.text,
              json_extract(p.label, '$.picturesFrom') AS pictures_from
       FROM documents d
       JOIN document_pages p ON p.document_id = d.id AND p.content_hash = d.content_hash
       WHERE d.id IN (SELECT value FROM json_each(?)) AND p.deleted_at IS NULL
         AND p.updated_at > ? AND p.updated_at > p.created_at
         AND json_extract(p.label, '$.picturesFrom') IS NOT NULL`,
      [JSON.stringify(changed.map(({ id }) => id)), since],
    )
    .map((page) => ({
      documentId: page.document_id,
      readAt: page.updated_at,
      text: pictureTextOf({ text: page.text, label: { picturesFrom: page.pictures_from } }),
    }))
    .filter(({ text }) => text !== "");
};
