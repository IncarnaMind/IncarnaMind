import type { Migration } from "./types";

export const migration: Migration = {
  version: 203,
  description:
    "Remember exported Word Citation bookmarks locally so reopening a Word file restores its Citations (#109)",
  sql: `
    CREATE TABLE word_export_citations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL,
      bookmark TEXT NOT NULL,
      expected_text TEXT NOT NULL,
      citations_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE (mind_id, bookmark)
    );
    CREATE INDEX word_export_citations_by_bookmark
      ON word_export_citations (bookmark)
      WHERE deleted_at IS NULL;
  `,
};
