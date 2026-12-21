import type { Migration } from "./types";

export const migration: Migration = {
  version: 50,
  description:
    "Files IncarnaMind wrote: their fingerprints, the Documents they became, and Count it (#80)",
  sql: `
      -- The content fingerprint of each file IncarnaMind wrote (src/core/documents/ownFiles.ts):
      -- the SHA-256 of its bytes, hex, as documents.content_hash is. kind is 'export' or
      -- 'source-pack', checked in code. Recorded before the file is written. No path: the
      -- same bytes are the same file wherever they are copied, on any device.
      CREATE TABLE own_files (
        id TEXT PRIMARY KEY NOT NULL,
        content_hash TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE INDEX own_files_by_content_hash ON own_files (content_hash) WHERE deleted_at IS NULL;

      -- own_file: the kind IncarnaMind wrote a Document's file as, set once a version of it
      -- has a recorded fingerprint, and kept when the User edits the file, since what it says
      -- still came from a Mind. NULL: the User's own file, or a source IncarnaMind saved (a
      -- web page, a Transcript). Checks leave such a Document out of their evidence unless
      -- counted_as_evidence is 1 (the User's "Count it"), its Folder counts IncarnaMind's
      -- files, or Settings does.
      ALTER TABLE documents ADD COLUMN own_file TEXT;
      ALTER TABLE documents ADD COLUMN counted_as_evidence INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX documents_by_own_file ON documents (own_file)
        WHERE deleted_at IS NULL AND own_file IS NOT NULL;

      -- Kept in step here, whichever comes first, so no way a Document gets a version (added,
      -- moved, a new version indexed, a later sync) can miss it. Derived on each device, like
      -- the keyword index, so updated_at is left alone.
      CREATE TRIGGER documents_own_file_added AFTER INSERT ON documents
      WHEN new.own_file IS NULL AND EXISTS (
        SELECT 1 FROM own_files WHERE content_hash = new.content_hash AND deleted_at IS NULL
      ) BEGIN
        UPDATE documents SET own_file = (
          SELECT kind FROM own_files WHERE content_hash = new.content_hash AND deleted_at IS NULL
          ORDER BY created_at, rowid LIMIT 1
        ) WHERE id = new.id;
      END;
      CREATE TRIGGER documents_own_file_versioned AFTER UPDATE OF content_hash ON documents
      WHEN new.own_file IS NULL AND EXISTS (
        SELECT 1 FROM own_files WHERE content_hash = new.content_hash AND deleted_at IS NULL
      ) BEGIN
        UPDATE documents SET own_file = (
          SELECT kind FROM own_files WHERE content_hash = new.content_hash AND deleted_at IS NULL
          ORDER BY created_at, rowid LIMIT 1
        ) WHERE id = new.id;
      END;
      CREATE TRIGGER own_files_recorded AFTER INSERT ON own_files
      WHEN new.deleted_at IS NULL BEGIN
        UPDATE documents SET own_file = new.kind
        WHERE content_hash = new.content_hash AND own_file IS NULL AND deleted_at IS NULL;
      END;

      -- A Folder where checks count IncarnaMind's files as evidence: the User switched their
      -- exclusion off there. 0 or 1.
      ALTER TABLE library_groups ADD COLUMN counts_own_files INTEGER NOT NULL DEFAULT 0;
    `,
};
