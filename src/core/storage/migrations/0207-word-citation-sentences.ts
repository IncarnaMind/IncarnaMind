import type { Migration } from "./types";

export const migration: Migration = {
  version: 207,
  description:
    "Remember the sentence each saved Word Citation stood on, and which Citations each saved file held (#4949)",
  sql: `
    ALTER TABLE word_export_citations ADD COLUMN sentences_json TEXT NOT NULL DEFAULT '[]';
    CREATE TABLE word_export_files (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      bookmarks_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE UNIQUE INDEX word_export_files_by_file
      ON word_export_files (file_id, mind_id);
  `,
};
