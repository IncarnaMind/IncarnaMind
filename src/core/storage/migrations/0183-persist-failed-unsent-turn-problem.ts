import type { Migration } from "./types";

export const migration: Migration = {
  version: 183,
  description:
    "Persist failed/unsent turn problem details, result metadata, and seen timestamps on own_ai_turns",
  sql: `
      ALTER TABLE own_ai_turns ADD COLUMN problem_detail TEXT;
      ALTER TABLE own_ai_turns ADD COLUMN result_meta TEXT;
      ALTER TABLE own_ai_turns ADD COLUMN seen_at TEXT;
      UPDATE own_ai_turns
        SET seen_at = updated_at
        WHERE outcome IN ('landed', 'stopped', 'failed', 'unsent') AND seen_at IS NULL;
      CREATE INDEX own_ai_turns_unseen
        ON own_ai_turns (mind_id, updated_at)
        WHERE deleted_at IS NULL
          AND seen_at IS NULL
          AND outcome IN ('landed', 'stopped', 'failed', 'unsent');
    `,
};
