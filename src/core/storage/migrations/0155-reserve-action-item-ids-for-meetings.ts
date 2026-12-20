import type { Migration } from "./types";

export const migration: Migration = {
  version: 155,
  description: "Reserve action item IDs for Meetings with no generated summary",
  sql: "ALTER TABLE meetings ADD COLUMN last_transcript_action_id INTEGER NOT NULL DEFAULT 0;",
};
