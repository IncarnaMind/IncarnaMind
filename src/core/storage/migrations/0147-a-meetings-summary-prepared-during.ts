import type { Migration } from "./types";

export const migration: Migration = {
  version: 147,
  description: "A Meeting’s summary prepared during the call",
  sql: "ALTER TABLE meetings ADD COLUMN summary TEXT;",
};
