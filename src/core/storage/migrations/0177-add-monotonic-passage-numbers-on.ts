import type { Migration } from "./types";

export const migration: Migration = {
  version: 177,
  description:
    "Add monotonic Passage numbers on agent_passage_handles for short Citation handles (#4065)",
  sql: `
      -- Monotonic per-pairing Passage number (P in [:P.Sxx]) on agent_passage_handles, unique
      -- across all rows (including soft-deleted) so a retired Passage number never aliases a new
      -- Passage. Rows migrated from 175 keep number NULL and continue resolving via handle.
      ALTER TABLE agent_passage_handles ADD COLUMN number INTEGER;
      CREATE UNIQUE INDEX agent_passage_handles_by_number
        ON agent_passage_handles (pairing_id, number)
        WHERE number IS NOT NULL;
    `,
};
