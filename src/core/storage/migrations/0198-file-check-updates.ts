import type { Migration } from "./types";

export const migration: Migration = {
  version: 198,
  description: "Store file check Yjs changes as appended update rows (#4392)",
  sql: `
      -- Each save of a file's or a Canvas's check appends one Yjs update row here instead of
      -- rewriting the whole document in file_checks.doc, and folds rows into one now and then.
      -- Existing rows from earlier versions keep their baseline in file_checks.doc until folded.
      CREATE TABLE file_check_updates (
        id TEXT PRIMARY KEY NOT NULL,
        check_id TEXT NOT NULL,
        data BLOB NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE INDEX file_check_updates_by_check
        ON file_check_updates (check_id) WHERE deleted_at IS NULL;
    `,
};
