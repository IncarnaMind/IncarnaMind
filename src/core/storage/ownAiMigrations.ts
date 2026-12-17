import type { Migration } from "./migrations";

export const ownAiMigrations: readonly Migration[] = [
  {
    version: 192,
    description:
      "Persist each connected AI program's last model list, model choice, own mode, and per-conversation chosen mode (#4442)",
    sql: `
      -- Last model list, chosen/last-ran model, and own mode observed per connected AI pairing
      -- (#4442), so the Note's box shows them before the first request after a restart without
      -- starting any program. Sync-ready: UUID id, ISO 8601 UTC timestamps, soft delete, no FK.
      CREATE TABLE own_ai_pairing_models (
        id TEXT PRIMARY KEY NOT NULL,
        pairing_id TEXT NOT NULL,
        models TEXT NOT NULL DEFAULT '[]',
        chosen_model TEXT,
        ran_model TEXT,
        own_mode TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX own_ai_pairing_models_by_pairing
        ON own_ai_pairing_models (pairing_id)
        WHERE deleted_at IS NULL;
      -- Permission mode explicitly chosen for a single conversation (#4442): never shared with
      -- other conversations of the same AI program.
      ALTER TABLE own_ai_conversations ADD COLUMN chosen_mode TEXT;
    `,
  },
  {
    version: 193,
    description:
      "Persist structured Fix and composed request data on own_ai_turns so Not sent requests resend whole (#822)",
    sql: "ALTER TABLE own_ai_turns ADD COLUMN request_payload TEXT;",
  },
  {
    version: 194,
    description: "Keep when a Note conversation request began (#4134)",
    sql: "ALTER TABLE own_ai_turns ADD COLUMN started_at TEXT;",
  },
];
