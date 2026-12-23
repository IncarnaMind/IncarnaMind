import { wordOriginOf } from "../shared/wordFiles";
import type { WordFileCheck, WordOrigin } from "./api";
import type { WordReview } from "./documents/formats/docxPackage";
import type { MindContent } from "./mindContent";
import type { Database } from "./storage";

/** A Word file about to be imported, and the Folder it goes into. */
export interface ArrivingWordFile {
  fileName: string;
  path: string;
  sha256: string;
  folderId: string | null;
}

/**
 * The Document of the last import of a file of this name into the Folder, added on its own, which
 * a different file can become a new version of.
 */
export function earlierDraftOf(
  db: Database,
  { fileName, path, sha256, folderId }: ArrivingWordFile,
): WordFileCheck["earlierDraft"] {
  const row = db.get<{ id: string; name: string }>(
    `SELECT d.id, d.name FROM word_packages p
     JOIN documents d ON d.id = p.document_id
     JOIN minds m ON m.id = p.mind_id
     WHERE p.file_name = ? AND m.folder_id IS ? AND p.deleted_at IS NULL
       AND d.deleted_at IS NULL AND d.source_kind = 'file' AND d.path != ?
       AND d.content_hash != ?
     ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1`,
    [fileName, folderId, path, sha256],
  );
  return row ? { documentId: row.id, name: row.name } : null;
}

/**
 * Whether the last Note made from the file is the User's own: from the same bytes, from the
 * Document at its place, or from a draft of its name in the Folder.
 */
function inOwnNote(
  db: Database,
  content: MindContent,
  { fileName, path, sha256, folderId }: ArrivingWordFile,
): boolean {
  const row = db.get<{ mind_id: string }>(
    `SELECT p.mind_id FROM word_packages p
     JOIN minds m ON m.id = p.mind_id
     LEFT JOIN documents d ON d.id = p.source_document_id AND d.deleted_at IS NULL
     WHERE p.deleted_at IS NULL AND m.deleted_at IS NULL
       AND (p.sha256 = ? OR d.path = ? OR (p.file_name = ? AND m.folder_id IS ?))
     ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1`,
    [sha256, path, fileName, folderId],
  );
  return (
    row !== undefined &&
    content.peek(row.mind_id, (blocks) => blocks.doc && wordOriginOf(blocks.doc)) === "own"
  );
}

/**
 * Whose document the import screen starts on: the User's when their own Note has the file, and
 * otherwise someone else's when it carries tracked changes, or comments a check didn't leave.
 */
export const likelyOrigin = (
  db: Database,
  content: MindContent,
  file: ArrivingWordFile,
  review: WordReview,
): WordOrigin =>
  (review.changes > 0 || review.comments > review.ownComments) && !inOwnNote(db, content, file)
    ? "someone-else"
    : "own";
