import type { Migration } from "./types";

export const migration: Migration = {
  version: 174,
  description:
    "Index the lookups a start and each added Document make, which read whole tables as the Library grew (#3989)",
  sql: `
      -- Whether any Document keeps text of an older version, asked at every start: it read every
      -- page and Passage row, 5 s at 10,000 Documents. A page row counts whatever its deleted_at.
      CREATE INDEX document_pages_by_any_version ON document_pages (document_id, content_hash);
      CREATE INDEX passages_dropped ON passages (document_id, content_hash)
        WHERE deleted_at IS NOT NULL;
      -- Each added Document forgets its version's fingerprints, whatever their deleted_at, asks
      -- whether the User removed its file from the Linked folder, and whether Organize let it go.
      CREATE INDEX text_fingerprints_by_document ON text_fingerprints (document_id, content_hash);
      CREATE INDEX documents_removed_by_place ON documents (linked_folder_id, relative_path)
        WHERE deleted_at IS NOT NULL;
      CREATE INDEX document_groups_let_go ON document_groups (document_id, content_hash)
        WHERE deleted_at IS NOT NULL;
      -- The name index's row of each Document, so rewriting a name finds it without reading the
      -- whole index: document_id is a column FTS5 can't look up. Part of that derived index, never
      -- synced; row is declared so VACUUM keeps it. A Document with more than one row keeps its
      -- newest: a rename rewrites only that one, and another would keep its old name findable.
      CREATE TABLE document_name_rows (
        row INTEGER PRIMARY KEY,
        document_id TEXT NOT NULL UNIQUE
      ) STRICT;
      INSERT INTO document_name_rows (row, document_id)
        SELECT max(rowid), document_id FROM document_names_fts GROUP BY document_id;
      DELETE FROM document_names_fts WHERE rowid NOT IN (SELECT row FROM document_name_rows);
    `,
};
