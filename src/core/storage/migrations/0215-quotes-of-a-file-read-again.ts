import type { Migration } from "./types";

export const migration: Migration = {
  version: 215,
  description: "Keep where a cited quote stands once its file is read again by a newer reader",
  // A quote of a Document's version (content_hash) as a Citation has it, with its Units and
  // Location, and its words and place as the same bytes read now (#5198). left_out: the place reads
  // on without the words, which stay cited; reworded_at: when they came to read otherwise.
  sql: `
      CREATE TABLE restated_quotes (
        id TEXT PRIMARY KEY NOT NULL,
        document_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        quote TEXT NOT NULL,
        page_from INTEGER,
        page_to INTEGER,
        location TEXT,
        now_quote TEXT NOT NULL,
        now_page_from INTEGER,
        now_page_to INTEGER,
        now_location TEXT,
        left_out INTEGER NOT NULL DEFAULT 0,
        reworded_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE INDEX restated_quotes_by_document ON restated_quotes (document_id, content_hash)
        WHERE deleted_at IS NULL;
    `,
};
