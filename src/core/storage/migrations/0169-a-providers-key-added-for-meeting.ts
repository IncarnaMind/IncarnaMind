import type { Migration } from "./types";

export const migration: Migration = {
  version: 169,
  description: "A provider's key added for meeting transcription and Document search alone (#3767)",
  sql: `
      -- Saved from Add a key… for those jobs: its models answer nothing in IncarnaMind, and none
      -- is offered in a model picker or made a default. A provider saved before stays a chat one.
      ALTER TABLE chat_providers ADD COLUMN jobs_only INTEGER NOT NULL DEFAULT 0;
    `,
};
