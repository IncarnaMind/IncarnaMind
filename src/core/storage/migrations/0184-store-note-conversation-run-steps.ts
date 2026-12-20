import type { Migration } from "./types";

export const migration: Migration = {
  version: 184,
  description:
    "Store Note-conversation run steps, active duration, and Document read coverage (#3977)",
  sql: `
      -- Persisted run steps, active duration (excluding question wait), true Document reading
      -- coverage, and read Document versions for resumed-session awareness on own_ai_turns (#3977).
      ALTER TABLE own_ai_turns ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE own_ai_turns ADD COLUMN worked_ms INTEGER;
      ALTER TABLE own_ai_turns ADD COLUMN reading TEXT;
      ALTER TABLE own_ai_turns ADD COLUMN read_versions TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE own_ai_turns ADD COLUMN compacted INTEGER NOT NULL DEFAULT 0;
    `,
};
