import type { Migration } from "./types";

export const migration: Migration = {
  version: 212,
  description: "Keep what read the pictures of each Document's version",
  // The reader, as a scan's; null until the pictures of the version indexed are read (#5038).
  sql: "ALTER TABLE documents ADD COLUMN pictures_read TEXT;",
};
