import type { Migration } from "./types";

export const migration: Migration = {
  version: 189,
  description: "Persist explicit request purpose on own_ai_turns (#4267)",
  sql: `
      ALTER TABLE own_ai_turns ADD COLUMN purpose TEXT;
    `,
};
