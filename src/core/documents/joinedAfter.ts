import type { Database } from "../storage";

/** A Document that joined, or took the version it has now, after a time asked about (ISO 8601, UTC). */
export interface JoinedDocument {
  id: string;
  joinedAt: string;
  /** When it took its version of now; its `joinedAt` while it still has its first. */
  versionSince: string;
}

/**
 * Those of the Documents `within` takes (a condition on `d`) that joined after `since`, added then
 * or, with `folderIds`, filed into one of those Folders then, or whose words are a newer version's since.
 */
export const joinedAfter = (
  db: Database,
  within: { where: string; params: readonly string[] },
  since: string,
  folderIds: readonly string[],
): JoinedDocument[] =>
  db
    .all<{ id: string; joined_at: string; version_since: string | null }>(
      `SELECT id, joined_at, version_since FROM (
         SELECT d.id, d.version_since, MAX(d.created_at, COALESCE((
           SELECT COALESCE(a.filed_at, a.created_at) FROM document_groups a
           WHERE a.document_id = d.id AND a.group_id IN (SELECT value FROM json_each(?)) AND a.deleted_at IS NULL
         ), d.created_at)) AS joined_at
         FROM documents d WHERE ${within.where}
       ) WHERE joined_at > ? OR version_since > ?`,
      [JSON.stringify(folderIds), ...within.params, since, since],
    )
    .map((row) => ({
      id: row.id,
      joinedAt: row.joined_at,
      versionSince: row.version_since ?? row.joined_at,
    }));
