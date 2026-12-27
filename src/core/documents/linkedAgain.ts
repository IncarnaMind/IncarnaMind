/**
 * A folder linked again within `RECENTLY_DELETED_DAYS` of its unlinking gets back what its files had:
 * highlights, check results, Tags. Its Linked folder is the one it was, and each Document that left
 * with it waits, still deleted, until its file is found: at its place, or its content under another
 * name. One whose file isn't there never comes back, and goes for good when its days are over.
 */

import { earliestRestorable } from "../earliestRestorable";
import type { Database } from "../storage";
import {
  foldPath,
  identityKey,
  isCaseOrFormAlias,
  rowIdentityKey,
  stillAtExactPath,
} from "./caseAlias";
import { type FileIdentity, isInside, pathIn, relativePath } from "./files";
import { FILE_COLUMNS, type FileRow } from "./libraryTypes";

/** `file_status` of a deleted Document waiting for its file, its Linked folder linked again. */
export const WAITS_FOR_FILE = "waits-for-file";

interface Owner {
  id: string;
  path: string;
}

interface ClaimSource {
  id: string;
  prefix: string;
  unlinkedAt: string | null;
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
     * The Linked folder last unlinked from this path, if non-purged Documents tied to it can still
     * come back or must stay kept out: also those still waiting for their file when it was unlinked
     * once more, or deleted by the User before an unlink that kept the remaining live Documents.
     */
    folderAt(path: string): string | null {
      const since = earliestRestorable(now());
      return (
        db.get<{ id: string }>(
          `SELECT l.id FROM linked_folders l
           WHERE l.path = ? AND l.deleted_at >= ? AND EXISTS (
             SELECT 1 FROM documents d
             WHERE d.linked_folder_id = l.id AND d.purged_at IS NULL AND d.deleted_at IS NOT NULL
               AND (d.file_status <> ? OR d.deleted_at >= ?))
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

    /**
     * Brings every non-purged deleted Document whose file lay inside `owner`, from Linked folders
     * that are gone or were just merged into `owner`, onto `owner` in one statement with its
     * relative path worked out again: User-deleted Documents stay deleted (restorable and kept out),
     * while Documents that left with an unlink within the time limit wait for their files. When two
     * old Documents claim one path, the one deleted last wins and the other stays as it is.
     */
    claim(
      owner: Owner,
      options: {
        mergedIds: ReadonlySet<string>;
        isIts: (path: string) => boolean;
        at: string;
      },
    ): void {
      const sources: ClaimSource[] = [];
      for (const row of db.all<{ id: string; path: string; deleted_at: string }>(
        "SELECT id, path, deleted_at FROM linked_folders WHERE deleted_at IS NOT NULL",
      )) {
        if (row.id === owner.id || !isInside(owner.path, row.path) || !options.isIts(row.path)) {
          continue;
        }
        sources.push({
          id: row.id,
          prefix: relativePath(owner.path, row.path),
          unlinkedAt: options.mergedIds.has(row.id) ? null : row.deleted_at,
        });
      }
      if (sources.length === 0) return;
      const since = earliestRestorable(options.at);
      db.run(
        `WITH sources(id, prefix, unlinked_at) AS (
           SELECT json_extract(value, '$.id'),
                  json_extract(value, '$.prefix'),
                  json_extract(value, '$.unlinkedAt')
           FROM json_each(?)
         ),
         candidates AS (
           SELECT
             d.id,
             d.rowid AS row_id,
             d.deleted_at,
             CASE WHEN s.prefix = '' THEN d.relative_path ELSE s.prefix || '/' || d.relative_path END AS new_rel,
             CASE
               WHEN (s.unlinked_at IS NOT NULL AND d.deleted_at = s.unlinked_at)
                 OR d.file_status = ?
               THEN ?
               ELSE d.file_status
             END AS new_status
           FROM documents d
           JOIN sources s ON s.id = d.linked_folder_id
           WHERE d.deleted_at IS NOT NULL
             AND d.purged_at IS NULL
             AND d.relative_path IS NOT NULL
             AND (
               d.deleted_at >= ?
               OR (d.file_status <> ? AND (s.unlinked_at IS NULL OR d.deleted_at <> s.unlinked_at))
             )
         ),
         winners AS (
           SELECT id, new_rel, new_status
           FROM (
             SELECT id, new_rel, new_status,
                    ROW_NUMBER() OVER (PARTITION BY new_rel ORDER BY deleted_at DESC, row_id DESC) AS rn
             FROM candidates
             WHERE NOT EXISTS (
               SELECT 1 FROM documents existing
               WHERE existing.linked_folder_id = ? AND existing.relative_path = candidates.new_rel
                 AND (existing.deleted_at IS NULL OR existing.deleted_at >= candidates.deleted_at)
             )
           )
           WHERE rn = 1
         )
         UPDATE documents
         SET linked_folder_id = ?,
             folder_id = NULL,
             source_kind = 'linked-folder',
             relative_path = winners.new_rel,
             file_status = winners.new_status,
             updated_at = ?
         FROM winners
         WHERE documents.id = winners.id`,
        [
          JSON.stringify(sources),
          WAITS_FOR_FILE,
          WAITS_FOR_FILE,
          since,
          WAITS_FOR_FILE,
          owner.id,
          owner.id,
          options.at,
        ],
      );
    },

    /** The waiting Document at this exact path in a folder linked again. */
    inPlace(owner: Owner, file: { path: string; kind: string }): FileRow | undefined {
      return waiting(owner, "relative_path", relativePath(owner.path, file.path)).find(
        (row) => row.kind === file.kind,
      );
    },

    /** A waiting Document whose file moved under another name while its folder was unlinked. */
    async byContent(
      owner: Owner,
      contentHash: string,
      identity?: FileIdentity | null,
      reserved?: ReadonlySet<string>,
    ): Promise<FileRow | undefined> {
      const myKey = identityKey(identity);
      const candidates = waiting(owner, "content_hash", contentHash).filter((row) => {
        const key = rowIdentityKey(row);
        return key === null || key === myKey || !reserved?.has(key);
      });
      const ordered =
        myKey === null
          ? candidates
          : [...candidates].sort(
              (a, b) => Number(rowIdentityKey(b) === myKey) - Number(rowIdentityKey(a) === myKey),
            );
      for (const row of ordered) {
        const its = row.relative_path === null ? row.path : pathIn(owner.path, row.relative_path);
        if (!(await stillAtExactPath(its, owner.path).catch(() => true))) return row;
      }
      return undefined;
    },

    /** Whether the User deleted the Document at this path by itself, so its file stays out. */
    keepsOut(owner: Owner, path: string): boolean {
      const latest = db.get<{ file_status: string }>(
        `SELECT file_status FROM documents
         WHERE linked_folder_id = ? AND relative_path = ? AND deleted_at IS NOT NULL
         ORDER BY deleted_at DESC, rowid DESC LIMIT 1`,
        [owner.id, relativePath(owner.path, path)],
      );
      return latest !== undefined && latest.file_status !== WAITS_FOR_FILE;
    },

    /** Latest User-deleted Document per relative path in `owner`, grouped by folded path. */
    keptOutByFoldedPath(owner: Owner): ReadonlyMap<string, FileRow[]> {
      const rows = db.all<FileRow>(
        `SELECT ${FILE_COLUMNS} FROM documents
         WHERE linked_folder_id = ? AND deleted_at IS NOT NULL AND relative_path IS NOT NULL
         ORDER BY deleted_at DESC, rowid DESC`,
        [owner.id],
      );
      const seenRel = new Set<string>();
      const byFolded = new Map<string, FileRow[]>();
      for (const row of rows) {
        const oldRel = row.relative_path;
        if (oldRel === null || seenRel.has(oldRel)) continue;
        seenRel.add(oldRel);
        if (row.file_status === WAITS_FOR_FILE) continue;
        const key = foldPath(oldRel);
        const list = byFolded.get(key);
        if (list) list.push(row);
        else byFolded.set(key, [row]);
      }
      return byFolded;
    },

    /**
     * Whether `path` is the same User-deleted file renamed only in case or Unicode form
     * (so it stays out), while a different file or a sibling on a case-sensitive disk comes in.
     */
    async keepsOutAlias(
      owner: Owner,
      path: string,
      contentHash: string,
      identity?: FileIdentity | null,
      byFolded?: ReadonlyMap<string, FileRow[]>,
    ): Promise<boolean> {
      const rel = relativePath(owner.path, path);
      const candidates = (byFolded ?? this.keptOutByFoldedPath(owner)).get(foldPath(rel));
      if (!candidates) return false;
      const myKey = identityKey(identity);
      for (const row of candidates) {
        const oldRel = row.relative_path;
        if (oldRel === null || !isCaseOrFormAlias(oldRel, rel)) continue;
        if (
          myKey !== null
            ? rowIdentityKey(row) !== myKey
            : rowIdentityKey(row) !== null || row.content_hash !== contentHash
        ) {
          continue;
        }
        const oldPath = pathIn(owner.path, oldRel);
        if (!(await stillAtExactPath(oldPath, owner.path).catch(() => true))) return true;
      }
      return false;
    },

    /** Per-pass checker that loads each Linked folder's User-deleted rows once, keyed by folded path. */
    keptOutChecker() {
      const byFolder = new Map<string, ReadonlyMap<string, FileRow[]>>();
      return (
        owner: Owner,
        path: string,
        contentHash: string,
        identity?: FileIdentity | null,
      ): Promise<boolean> => {
        let map = byFolder.get(owner.id);
        if (!map) {
          map = this.keptOutByFoldedPath(owner);
          byFolder.set(owner.id, map);
        }
        return this.keepsOutAlias(owner, path, contentHash, identity, map);
      };
    },
  };
}
