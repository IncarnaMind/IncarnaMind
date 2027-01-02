import type { Migration } from "./types";

export const migration: Migration = {
  version: 219,
  description: "Keep what the User enters in a Canvas's localStorage",
  sql: `
    CREATE TABLE canvas_storage (
      id TEXT PRIMARY KEY NOT NULL,
      canvas_id TEXT NOT NULL REFERENCES canvases (id),
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    ) STRICT;
    CREATE UNIQUE INDEX canvas_storage_by_canvas_key ON canvas_storage (canvas_id, key);
    CREATE INDEX canvas_storage_live ON canvas_storage (canvas_id) WHERE deleted_at IS NULL;
  `,
};
