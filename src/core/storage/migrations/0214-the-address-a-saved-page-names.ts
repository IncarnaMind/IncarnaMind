import type { Migration } from "./types";

export const migration: Migration = {
  version: 214,
  description: "Keep the web address a page saved as a file names as its own",
  // Read from the .html file of the version content_hash names, as METADATA_VERSION 6 asks (#5152).
  sql: "ALTER TABLE documents ADD COLUMN saved_from TEXT;",
};
