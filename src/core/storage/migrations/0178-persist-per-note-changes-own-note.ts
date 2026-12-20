import type { Migration } from "./types";

export const migration: Migration = {
  version: 178,
  description:
    "Persist per-Note changes (own Note and others, request ids, and touched Block ids) on own-AI turns",
  sql: `
      ALTER TABLE own_ai_turns ADD COLUMN note_changes TEXT NOT NULL DEFAULT '[]';
    `,
};
