import type { Migration } from "./types";

export const migration: Migration = {
  version: 209,
  description: "Keep when a Document took the version it has now",
  // Null while it has its first version, and for one that took its version before this.
  sql: "ALTER TABLE documents ADD COLUMN version_since TEXT;",
};
