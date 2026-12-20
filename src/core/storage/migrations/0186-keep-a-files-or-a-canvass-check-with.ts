import type { Migration } from "./types";

export const migration: Migration = {
  version: 186,
  description: "Keep a file's or a Canvas's check with it and its version, not in a Note (#4170)",
  sql: `
      -- One check a version of a Document or a Canvas: a Yjs document holding its lines with their
      -- check marks and the check's settings, as a Note's holds them. A version checked before
      -- this kept its results in a Note of its own, which stays where it is. A Document's version
      -- is its content hash, a Canvas's its version number.
      CREATE TABLE file_checks (
        id TEXT PRIMARY KEY NOT NULL,
        item_kind TEXT NOT NULL CHECK (item_kind IN ('document', 'canvas')),
        item_id TEXT NOT NULL,
        version TEXT NOT NULL,
        doc BLOB NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX file_checks_version
        ON file_checks (item_kind, item_id, version) WHERE deleted_at IS NULL;
    `,
};
