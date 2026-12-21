import type { Migration } from "./types";

export const migration: Migration = {
  version: 202,
  description:
    "Track which word_packages row a duplicated Note was copied from so source links stay within its copy lineage (#1037)",
  sql: `
      ALTER TABLE word_packages ADD COLUMN copied_from_package_id TEXT;
      CREATE INDEX word_packages_by_copied_from ON word_packages (copied_from_package_id)
        WHERE copied_from_package_id IS NOT NULL AND deleted_at IS NULL;

      -- Copies made before this say which Note they came from: follow that up to the import, by
      -- Note and never by content, which would join separate imports of one file.
      WITH RECURSIVE line (copy_id, package_id, depth) AS (
        SELECT id, id, 0 FROM word_packages
        UNION ALL
        SELECT line.copy_id, source.id, line.depth + 1
        FROM line
        JOIN word_packages here ON here.id = line.package_id
        JOIN minds ON minds.id = here.mind_id
        JOIN word_packages source
          ON source.mind_id = minds.duplicated_from_mind_id AND source.sha256 = here.sha256
      )
      UPDATE word_packages SET copied_from_package_id = root.package_id
      FROM (
        SELECT copy_id, package_id, MAX(depth) FROM line WHERE depth > 0 GROUP BY copy_id
      ) AS root
      WHERE word_packages.id = root.copy_id;
    `,
};
