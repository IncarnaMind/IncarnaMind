import type { Migration } from "./types";

export const migration: Migration = {
  version: 202,
  description:
    "Track which word_packages row a duplicated Note was copied from so source links stay within its copy lineage (#1037)",
  sql: `
      ALTER TABLE word_packages ADD COLUMN copied_from_package_id TEXT;
      CREATE INDEX word_packages_by_copied_from ON word_packages (copied_from_package_id)
        WHERE copied_from_package_id IS NOT NULL AND deleted_at IS NULL;
    `,
};
