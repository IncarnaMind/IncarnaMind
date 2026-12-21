import type { Migration } from "./types";

export const migration: Migration = {
  version: 149,
  description: "Locally corrected decisions and actions in a stopped Meeting",
  sql: "ALTER TABLE meetings ADD COLUMN summary_corrections TEXT;",
};
