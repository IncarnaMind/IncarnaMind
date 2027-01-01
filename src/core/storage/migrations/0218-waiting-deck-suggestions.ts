import type { Migration } from "./types";

export const migration: Migration = {
  version: 218,
  description: "Keep waiting Deck suggestions across restarts",
  sql: `
    CREATE TABLE deck_proposals (
      id TEXT PRIMARY KEY NOT NULL,
      document_id TEXT NOT NULL,
      base_version TEXT NOT NULL,
      proposal TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    ) STRICT;
    CREATE INDEX deck_proposals_by_document ON deck_proposals (document_id)
      WHERE deleted_at IS NULL;
  `,
};
