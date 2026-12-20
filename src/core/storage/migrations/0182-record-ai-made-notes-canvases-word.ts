import type { Migration } from "./types";

export const migration: Migration = {
  version: 182,
  description:
    "Record AI-made Notes, Canvases, Word files and handed files with per-version provenance",
  sql: `
      -- Local per-version provenance for what the User's AI made or changed: Notes written/changed
      -- in a Note's conversation turn (with a read-only state snapshot), plus model and
      -- conversation links for Canvas versions, Word file versions (save_as_word) and handed file
      -- versions (hand_over_file). Sync-ready: UUID ids, ISO 8601 UTC timestamps, soft deletes via
      -- deleted_at, and no foreign keys.
      CREATE TABLE ai_outputs (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        version_number INTEGER,
        title TEXT NOT NULL DEFAULT '',
        pairing_id TEXT NOT NULL,
        agent TEXT NOT NULL DEFAULT '',
        model TEXT,
        conversation_id TEXT,
        turn_id TEXT,
        created_note INTEGER NOT NULL DEFAULT 0,
        changed_count INTEGER NOT NULL DEFAULT 0,
        waiting_count INTEGER NOT NULL DEFAULT 0,
        first_block_id TEXT,
        request_ids TEXT NOT NULL DEFAULT '[]',
        saved_path TEXT,
        snapshot BLOB,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE INDEX ai_outputs_by_updated ON ai_outputs (updated_at DESC) WHERE deleted_at IS NULL;
      CREATE INDEX ai_outputs_by_turn ON ai_outputs (turn_id) WHERE deleted_at IS NULL;
      CREATE INDEX ai_outputs_by_target ON ai_outputs (kind, target_id, version_number)
        WHERE deleted_at IS NULL;
      CREATE INDEX ai_outputs_by_conversation ON ai_outputs (conversation_id)
        WHERE deleted_at IS NULL;
    `,
};
