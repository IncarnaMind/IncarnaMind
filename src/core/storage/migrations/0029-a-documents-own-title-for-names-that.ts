import type { Migration } from "./types";

export const migration: Migration = {
  version: 29,
  description: "A Document's own title, for names that are machine-made",
  // Read with the metadata (METADATA_VERSION 2 in src/core/documents/processing.ts):
  // Documents from before are read again in the background, once.
  sql: `ALTER TABLE documents ADD COLUMN title TEXT;`,
};
