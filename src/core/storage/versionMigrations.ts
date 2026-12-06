import type { Migration } from "./migrateRunner";

/** Migrations added for unified item version provenance (#4171). */
export const versionMigrations: readonly Migration[] = [
  {
    version: 186,
    description: "Record who made each Note, handed-file and deck version (#4171)",
    sql: `
      ALTER TABLE mind_checkpoints ADD COLUMN actor_kind TEXT;
      ALTER TABLE mind_checkpoints ADD COLUMN agent TEXT;
      ALTER TABLE mind_checkpoints ADD COLUMN pairing_id TEXT;
      ALTER TABLE mind_checkpoints ADD COLUMN conversation_id TEXT;
      ALTER TABLE mind_checkpoints ADD COLUMN turn_id TEXT;
      ALTER TABLE mind_checkpoints ADD COLUMN request TEXT;
      ALTER TABLE mind_checkpoints ADD COLUMN restored_from TEXT;

      ALTER TABLE agent_file_versions ADD COLUMN restored_from INTEGER;

      CREATE TABLE deck_version_actors (
        id TEXT PRIMARY KEY NOT NULL,
        document_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        agent TEXT,
        pairing_id TEXT,
        request TEXT,
        restored_from_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE INDEX deck_version_actors_by_doc
        ON deck_version_actors (document_id, created_at DESC)
        WHERE deleted_at IS NULL;
    `,
  },
];
