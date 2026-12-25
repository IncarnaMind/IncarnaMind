import { UUID_V4_SQL } from "./helpers";
import type { Migration } from "./types";

export const migration: Migration = {
  version: 215,
  description: "A folder whose linking the app stopped in gets the Folder it lacks (#5195)",
  sql: `
      -- Linking wrote the Linked folder first and its Folder after, so a stop between left it with
      -- none. One the User stopped filing as a Folder has none bound to it either, but one was made
      -- as it was linked, and its files' filings stay as deleted rows. So only a Linked folder with
      -- no Folder made in the seconds after it, and never looked through or with files of which none
      -- was ever filed, was cut off. The first start binds these, as it does those migration 162 lists:
      -- one linked before 162 got its Folder then, so having none now is the User's doing.
      INSERT INTO device_settings (id, key, value, created_at, updated_at)
        SELECT ${UUID_V4_SQL}, 'linkedFoldersToBind',
          json_object('linkedFolderIds', json(ids), 'tries', 0), at, at FROM (
          SELECT json_group_array(lf.id) AS ids, COUNT(*) AS count,
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS at
          FROM linked_folders lf
          WHERE lf.deleted_at IS NULL
            AND lf.created_at >= (SELECT applied_at FROM schema_migrations WHERE version = 162)
            AND lf.id NOT IN (
              SELECT json_extract(s.value, '$.linkedFolderId') FROM device_settings s
              WHERE (s.key = 'examples' OR s.key LIKE 'examples.%') AND s.deleted_at IS NULL
                AND json_valid(s.value) AND json_extract(s.value, '$.linkedFolderId') IS NOT NULL)
            AND NOT EXISTS (
              SELECT 1 FROM library_groups g WHERE g.purged_at IS NULL AND g.bound_folder_id IN
                (SELECT id FROM folders WHERE linked_folder_id = lf.id AND relative_path = ''))
            AND NOT EXISTS (
              SELECT 1 FROM library_groups g
              WHERE (julianday(g.created_at) - julianday(lf.created_at)) * 86400 BETWEEN 0 AND 5)
            AND NOT EXISTS (
              SELECT 1 FROM document_groups a JOIN documents d ON d.id = a.document_id
              WHERE d.linked_folder_id = lf.id)
            AND (
              EXISTS (SELECT 1 FROM documents d WHERE d.linked_folder_id = lf.id)
              OR NOT EXISTS (SELECT 1 FROM linked_folder_baselines b
                WHERE b.linked_folder_id = lf.id AND b.deleted_at IS NULL))
        )
        WHERE count > 0 AND NOT EXISTS (SELECT 1 FROM device_settings
          WHERE key = 'linkedFoldersToBind' AND deleted_at IS NULL);
    `,
};
