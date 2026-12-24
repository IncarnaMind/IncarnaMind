/**
 * A folder linked again within `RECENTLY_DELETED_DAYS` of its unlinking gets back what its files had:
 * highlights, check results, Tags. Its Linked folder is the one it was, and each Document that left
 * with it waits, still deleted, until its file is found: at its place, or its content under another
 * name. One whose file isn't there never comes back, and goes for good when its days are over.
 */

import { earliestRestorable } from "../earliestRestorable";
import type { Database } from "../storage";
import { pathIn, relativePath, statFile } from "./files";
import { FILE_COLUMNS, type FileRow } from "./libraryTypes";

/** `file_status` of a deleted Document waiting for its file, its Linked folder linked again. */
export const WAITS_FOR_FILE = "waits-for-file";

interface Owner {
  id: string;
  path: string;
}

export function createLinkedAgain({ db, now }: { db: Database; now: () => string }) {
  const waiting = (owner: Owner, where: string, value: string): FileRow[] =>
    db.all<FileRow>(
      `SELECT ${FILE_COLUMNS} FROM documents
       WHERE linked_folder_id = ? AND ${where} = ? AND deleted_at >= ? AND purged_at IS NULL
         AND file_status = ? ORDER BY deleted_at DESC, created_at, id`,
      [owner.id, value, earliestRestorable(now()), WAITS_FOR_FILE],
    );

  return {
    /**
     * The Linked folder last unlinked from this path, if Documents that left with it can still come
     * back: also those still waiting for their file when it was unlinked once more.
     */
    folderAt(path: string): string | null {
      const since = earliestRestorable(now());
      return (
        db.get<{ id: string }>(
          `SELECT l.id FROM linked_folders l
           WHERE l.path = ? AND l.deleted_at >= ? AND EXISTS (
             SELECT 1 FROM documents d
             WHERE d.linked_folder_id = l.id AND d.purged_at IS NULL AND (d.deleted_at = l.deleted_at
               OR (d.file_status = ? AND d.deleted_at >= ?)))
           ORDER BY l.deleted_at DESC LIMIT 1`,
          [path, since, WAITS_FOR_FILE, since],
        )?.id ?? null
      );
    },

    /** Links it again, reading: the Documents that left with it, by the unlink's own moment, wait for their files. */
    link(id: string, at: string): void {
      db.run(
        `UPDATE documents SET file_status = ?
         WHERE linked_folder_id = ? AND purged_at IS NULL
           AND deleted_at = (SELECT deleted_at FROM linked_folders WHERE id = ?)`,
        [WAITS_FOR_FILE, id, id],
      );
      db.run(
        "UPDATE linked_folders SET deleted_at = NULL, paused = 0, updated_at = ? WHERE id = ?",
        [at, id],
      );
    },

    /** The waiting Document this file is. */
    async documentOf(
      owner: Owner,
      file: { path: string; kind: string },
      contentHash: string,
    ): Promise<FileRow | undefined> {
      const inPlace = waiting(owner, "relative_path", relativePath(owner.path, file.path)).find(
        (row) => row.kind === file.kind,
      );
      if (inPlace) return inPlace;
      for (const row of waiting(owner, "content_hash", contentHash)) {
        const its = row.relative_path === null ? row.path : pathIn(owner.path, row.relative_path);
        if (!(await statFile(its).catch(() => true))) return row;
      }
      return undefined;
    },

    /** Whether the User deleted the Document at this path by itself, so its file stays out. */
    keepsOut: (owner: Owner, path: string): boolean =>
      db.get(
        `SELECT 1 FROM documents
         WHERE linked_folder_id = ? AND relative_path = ? AND deleted_at IS NOT NULL
           AND file_status <> ?`,
        [owner.id, relativePath(owner.path, path), WAITS_FOR_FILE],
      ) !== undefined,
  };
}
