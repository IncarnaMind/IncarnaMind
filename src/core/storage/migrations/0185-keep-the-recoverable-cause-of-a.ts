import type { Migration } from "./types";

export const migration: Migration = {
  version: 185,
  description: "Keep the recoverable cause of a refused Note write (#3970)",
  sql: `
      ALTER TABLE agent_activity ADD COLUMN write_problem TEXT;
    `,
};
