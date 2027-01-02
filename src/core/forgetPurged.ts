import { existsSync } from "node:fs";
import { forgetNoteNames } from "./forgetNoteNames";
import { forgetPurgedActivity } from "./forgetPurgedActivity";
import type { Database } from "./storage";

const IN = "IN (SELECT value FROM json_each(?))";

/**
 * Clears the names, first words and quotes still kept with what was deleted permanently, by an
 * earlier version too. A Document a Citation still quotes keeps its own (ADR-0010). In the
 * caller's transaction, once the text no Citation needs is gone.
 */
export function forgetPurged(db: Database, at: string): void {
  const purged = "(SELECT id FROM minds WHERE purged_at IS NOT NULL)";
  db.run(
    `UPDATE minds SET title = '', auto_title = '', updated_at = ?
     WHERE purged_at IS NOT NULL AND (title <> '' OR auto_title <> '')`,
    [at],
  );
  db.run(
    `UPDATE canvases SET title = '', updated_at = ? WHERE purged_at IS NOT NULL AND title <> ''`,
    [at],
  );
  db.run(
    `DELETE FROM canvas_storage WHERE canvas_id IN (SELECT id FROM canvases WHERE purged_at IS NOT NULL)`,
  );
  for (const table of ["library_groups", "tags"]) {
    db.run(
      `UPDATE ${table} SET name = '', description = '', updated_at = ?
       WHERE purged_at IS NOT NULL AND (name <> '' OR description <> '')`,
      [at],
    );
  }
  db.run(
    `UPDATE agent_requests SET title = '', sentences = '[]', text = '', named = NULL,
       deleted_at = coalesce(deleted_at, ?), updated_at = ?
     WHERE mind_id IN ${purged} AND (deleted_at IS NULL OR title <> '' OR text <> '')`,
    [at, at],
  );
  db.run(
    `UPDATE word_packages SET file_name = '', updated_at = ?
     WHERE deleted_at IS NOT NULL AND file_name <> '' AND mind_id IN ${purged}`,
    [at],
  );
  db.run(
    `UPDATE ai_outputs SET title = '', updated_at = ?
     WHERE kind = 'note' AND deleted_at IS NOT NULL AND title <> ''`,
    [at],
  );
  db.run(
    `UPDATE mind_reframed_results SET results = '', updated_at = ?
     WHERE deleted_at IS NOT NULL AND results <> ''`,
    [at],
  );
  forgetNoteNames(db);
  forgetPurgedActivity(db, at);
  forgetDocuments(db, at);
}

function forgetDocuments(db: Database, at: string): void {
  // Kept for a Citation until no Note had it any more (`releaseKeptText`).
  db.run(
    `DELETE FROM document_pages WHERE deleted_at IS NOT NULL
       AND document_id IN (SELECT id FROM documents WHERE purged_at IS NOT NULL)`,
  );
  const ids = db.all<{ id: string }>(
    `SELECT id FROM documents d WHERE purged_at IS NOT NULL AND deleted_at IS NOT NULL
       AND (name <> '' OR title IS NOT NULL OR (path IS NOT NULL AND source_kind <> 'data-folder'))
       AND NOT EXISTS (SELECT 1 FROM document_pages p WHERE p.document_id = d.id)`,
  );
  if (ids.length === 0) return;
  const list = JSON.stringify(ids.map((row) => row.id));
  // A Linked folder's file keeps its relative_path, which keeps it out of the Library, and a file
  // of ours its path until it is removed (`forgetGonePlaces`).
  db.run(
    `UPDATE documents SET name = '', title = NULL, aliases = NULL, file_properties = NULL,
       speakers = NULL, saved_from = NULL, failure_message = NULL,
       path = CASE WHEN source_kind = 'data-folder' THEN path END, updated_at = ?
     WHERE id ${IN}`,
    [at, list],
  );
  db.run(
    `DELETE FROM document_names_fts
     WHERE rowid IN (SELECT row FROM document_name_rows WHERE document_id ${IN})`,
    [list],
  );
  db.run(`DELETE FROM document_name_rows WHERE document_id ${IN}`, [list]);
  db.run(
    `UPDATE agent_citations SET quote = '', document_name = '',
       deleted_at = coalesce(deleted_at, ?), updated_at = ?
     WHERE document_id ${IN}`,
    [at, at, list],
  );
  db.run(
    `UPDATE agent_passage_handles SET transcript_before = NULL, updated_at = ?
     WHERE transcript_before IS NOT NULL AND document_id ${IN}`,
    [at, list],
  );
}

/** Forgets where the files of Documents deleted permanently were in the data folder, once removed. */
export function forgetGonePlaces(db: Database, at: string): void {
  const gone = db
    .all<{ id: string; path: string }>(
      `SELECT id, path FROM documents d
       WHERE purged_at IS NOT NULL AND name = '' AND source_kind = 'data-folder'
         AND path IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM found_sources f
           WHERE f.document_id = d.id AND f.deleted_at IS NULL)`,
    )
    .filter((row) => !existsSync(row.path));
  if (gone.length === 0) return;
  db.run(`UPDATE documents SET path = NULL, relative_path = NULL, updated_at = ? WHERE id ${IN}`, [
    at,
    JSON.stringify(gone.map((row) => row.id)),
  ]);
}
