import type { Migration } from "./types";

export const migration: Migration = {
  version: 157,
  description: "Meeting write-up templates in Skills (#688)",
  sql: "ALTER TABLE skills ADD COLUMN meeting_template INTEGER NOT NULL DEFAULT 0;",
};
