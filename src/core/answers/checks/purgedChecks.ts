import { FILE_CHECK_PREFIX } from "../../../shared/fileCheckTarget";
import type { Database } from "../../storage";
import { EMPTY_CHECK_DOC } from "./fileCheckDocs";

/**
 * Empties the checks of these files and Canvases as they are deleted permanently, since a check holds
 * its file's whole text, and of any deleted permanently before, whose checks earlier versions left.
 * In the caller's transaction, before the text the checks retained is looked at.
 */
export function dropPurgedChecks(db: Database, itemIds: readonly string[], at: string): void {
  const ids = db
    .all<{ id: string }>(
      `SELECT c.id FROM file_checks c
       WHERE (c.item_id IN (SELECT value FROM json_each(?))
           OR EXISTS (SELECT 1 FROM documents d
                WHERE c.item_kind = 'document' AND d.id = c.item_id AND d.purged_at IS NOT NULL)
           OR EXISTS (SELECT 1 FROM canvases v
                WHERE c.item_kind = 'canvas' AND v.id = c.item_id AND v.purged_at IS NOT NULL))
         AND (c.deleted_at IS NULL OR length(c.doc) > 0
           OR EXISTS (SELECT 1 FROM file_check_updates u WHERE u.check_id = c.id))`,
      [JSON.stringify(itemIds)],
    )
    .map((row) => row.id);
  if (ids.length === 0) return;
  const checks = JSON.stringify(ids);
  const targets = JSON.stringify(ids.map((id) => `${FILE_CHECK_PREFIX}${id}`));
  const IN = "IN (SELECT value FROM json_each(?))";
  db.run(`DELETE FROM file_check_updates WHERE check_id ${IN}`, [checks]);
  db.run(
    `UPDATE file_checks SET doc = ?, deleted_at = coalesce(deleted_at, ?), updated_at = ?
     WHERE id ${IN}`,
    [EMPTY_CHECK_DOC, at, at, checks],
  );
  db.run(`DELETE FROM ai_use WHERE mind_id ${IN}`, [targets]);
  db.run(
    `UPDATE mind_reframed_results SET deleted_at = ?, updated_at = ?
     WHERE mind_id ${IN} AND deleted_at IS NULL`,
    [at, at, targets],
  );
  db.run(
    `UPDATE retained_versions SET deleted_at = ?, updated_at = ?
     WHERE deleted_at IS NULL AND kind = 'check-result' AND owner_id ${IN}`,
    [at, at, targets],
  );
}

/**
 * Drops the readings a stop, or a full disk, left half made: one takes its check's place as it is
 * done, so one whose version still ends in `mark` at the start never did, and is made again (#5198).
 */
export function dropCutOffReadings(db: Database, mark: string, at: string): void {
  const cutOff = "SELECT id FROM file_checks WHERE version LIKE '%' || ? AND deleted_at IS NULL";
  db.transaction(() => {
    db.run(`DELETE FROM file_check_updates WHERE check_id IN (${cutOff})`, [mark]);
    db.run(`UPDATE file_checks SET deleted_at = ?, updated_at = ? WHERE id IN (${cutOff})`, [
      at,
      at,
      mark,
    ]);
  });
}
