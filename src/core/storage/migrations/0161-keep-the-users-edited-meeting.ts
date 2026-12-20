import type { Migration } from "./types";

export const migration: Migration = {
  version: 161,
  description: "Keep the User’s edited meeting summary separately from generated text",
  sql: "ALTER TABLE meetings ADD COLUMN edited_summary_content TEXT;",
};
