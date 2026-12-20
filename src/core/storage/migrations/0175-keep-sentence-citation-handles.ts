import type { Migration } from "./types";

export const migration: Migration = {
  version: 175,
  description: "Keep sentence Citation handles across restarts per pairing (#4040)",
  sql: `
      -- Pairing-scoped sentence Citation handles minted by search and read_passages with
      -- cited: true (#4040). Kept across restarts while the Passage's content_hash and text_hash
      -- still match, bounded per pairing; soft-deleted when pruned or when the pairing is
      -- disconnected. Unique across all rows (including soft-deleted) so an old handle never
      -- aliases a new Passage.
      CREATE TABLE agent_passage_handles (
        id TEXT PRIMARY KEY NOT NULL,
        pairing_id TEXT NOT NULL,
        handle TEXT NOT NULL,
        passage_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        document_id TEXT,
        position INTEGER,
        transcript_before TEXT,
        last_used INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX agent_passage_handles_by_handle
        ON agent_passage_handles (pairing_id, handle);
      CREATE INDEX agent_passage_handles_by_lru
        ON agent_passage_handles (pairing_id, updated_at, last_used, id)
        WHERE deleted_at IS NULL;
    `,
};
