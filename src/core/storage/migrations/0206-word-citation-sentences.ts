import type { Migration } from "./types";

export const migration: Migration = {
  version: 206,
  description:
    "Remember the sentence each saved Word Citation stood on, and which Citations each saved file held (#4949)",
  sql: `
    ALTER TABLE word_export_citations ADD COLUMN sentences_json TEXT NOT NULL DEFAULT '[]';
    CREATE TABLE word_export_files (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL,
      bookmarks_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX word_export_files_by_mind
      ON word_export_files (mind_id)
      WHERE deleted_at IS NULL;
  `,
};
