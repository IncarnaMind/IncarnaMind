import type { Database } from "../storage";

/**
 * The folder on disk a Folder is bound to (ADR-0030), null while its Linked folder is unlinked. The
 * column keeps it, so that a folder linked again gets the Folder it had, with the Notes in it.
 */
export const BOUND_FOLDER_ID = `(SELECT library_groups.bound_folder_id WHERE NOT EXISTS (
  SELECT 1 FROM folders f JOIN linked_folders l ON l.id = f.linked_folder_id
  WHERE f.id = library_groups.bound_folder_id AND l.deleted_at IS NOT NULL))`;

/** The Folders bound to a Linked folder's own folder, or to one inside it: its own id, then its Linked folder's. */
const OF_LINKED = `(bound_folder_id = ? OR bound_folder_id IN
  (SELECT id FROM folders WHERE linked_folder_id = ?))`;

export function createBoundFolders(options: {
  db: Database;
  now: () => string;
  changed: () => void;
}) {
  const { db, now, changed } = options;

  return {
    /** The live Folder bound to the first of these folders on disk that has one (ADR-0030), or null. */
    boundTo(folderIds: readonly string[]): string | null {
      for (const folderId of folderIds) {
        const row = db.get<{ id: string }>(
          `SELECT id FROM library_groups WHERE bound_folder_id = ? AND deleted_at IS NULL
           ORDER BY created_at LIMIT 1`,
          [folderId],
        );
        if (row) return row.id;
      }
      return null;
    },

    /**
     * Unbinds the Folders bound to a Linked folder's folders, its own (`ownFolderId`) included
     * though a scan may not have made its row, once it is unlinked (ADR-0030). Returns the live ones.
     */
    unbindLinkedFolder(linkedFolderId: string, ownFolderId: string): string[] {
      const params = [ownFolderId, linkedFolderId];
      const bound = db.all<{ id: string; live: number }>(
        `SELECT id, deleted_at IS NULL AS live FROM library_groups WHERE ${OF_LINKED}`,
        params,
      );
      if (bound.length === 0) return [];
      db.run(
        `UPDATE library_groups SET updated_at = ?, bound_folder_id =
           (SELECT f.id FROM folders f WHERE f.id = library_groups.bound_folder_id)
         WHERE ${OF_LINKED}`,
        [now(), ...params],
      );
      changed();
      return bound.flatMap((row) => (row.live ? [row.id] : []));
    },

    /**
     * Its Linked folder is linked again: the Folders it had are bound as they were. Returns the ones
     * unlinking took away, outermost first, for the caller to bring back. One the User deleted since
     * stays out, bound to nothing.
     */
    bindLinkedAgain(linkedFolderId: string, ownFolderId: string): { id: string; own: boolean }[] {
      const params = [ownFolderId, linkedFolderId];
      db.run(
        `UPDATE library_groups SET bound_folder_id = NULL
         WHERE ${OF_LINKED} AND deleted_at IS NOT NULL
           AND (deleted_quietly = 0 OR purged_at IS NOT NULL)`,
        params,
      );
      changed();
      return db
        .all<{ id: string; own: number }>(
          `SELECT g.id, g.bound_folder_id = ? AS own FROM library_groups g JOIN folders f ON f.id = g.bound_folder_id
           WHERE (g.bound_folder_id = ? OR f.linked_folder_id = ?) AND g.deleted_at IS NOT NULL
           ORDER BY length(f.relative_path), g.id`,
          [ownFolderId, ...params],
        )
        .map((row) => ({ id: row.id, own: row.own === 1 }));
    },

    /**
     * The live Folders bound to a Linked folder's own folder (`ownFolderId`) or to a folder inside
     * it, each with that folder's path inside it ('' for its own).
     */
    boundToLinkedFolder(
      linkedFolderId: string,
      ownFolderId: string,
    ): { id: string; relativePath: string }[] {
      return db.all<{ id: string; relativePath: string }>(
        `SELECT g.id, CASE WHEN g.bound_folder_id = ? THEN '' ELSE f.relative_path END
           AS relativePath
         FROM library_groups g LEFT JOIN folders f ON f.id = g.bound_folder_id
         WHERE g.deleted_at IS NULL AND (g.bound_folder_id = ? OR f.linked_folder_id = ?)`,
        [ownFolderId, ownFolderId, linkedFolderId],
      );
    },
  };
}
