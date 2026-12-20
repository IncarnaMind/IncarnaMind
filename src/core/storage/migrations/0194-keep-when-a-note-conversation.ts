import type { Migration } from "./types";

export const migration: Migration = {
  version: 194,
  description: "Keep when a Note conversation request began (#4134)",
  sql: "ALTER TABLE own_ai_turns ADD COLUMN started_at TEXT;",
};
