import type { Migration } from "./migrations";

export const citedPageMigrations: readonly Migration[] = [
  {
    version: 197,
    description:
      "Keep column-aware sheet cited pages in cited_page_slices so older builds never collect or draw them (#3963)",
    sql: `
      -- Column-aware sheet cited pages (#3963), stored apart from cited_pages (and their
      -- pictures in "Cited page slices" rather than "Cited pages") so an earlier build's
      -- row-only collector, sweep and capture worker leave them untouched across rollback.
      CREATE TABLE cited_page_slices (
        id TEXT PRIMARY KEY NOT NULL,
        document_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        page_from INTEGER NOT NULL,
        page_to INTEGER NOT NULL,
        area TEXT NOT NULL,
        image_type TEXT,
        width INTEGER,
        height INTEGER,
        text TEXT,
        tries INTEGER NOT NULL DEFAULT 0,
        saved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX cited_page_slices_by_place
        ON cited_page_slices (document_id, content_hash, page_from, page_to, area)
        WHERE deleted_at IS NULL;
      CREATE INDEX cited_page_slices_waiting ON cited_page_slices (created_at)
        WHERE deleted_at IS NULL AND image_type IS NULL;
      CREATE INDEX cited_page_slices_gone ON cited_page_slices (deleted_at)
        WHERE deleted_at IS NOT NULL;
    `,
  },
];
