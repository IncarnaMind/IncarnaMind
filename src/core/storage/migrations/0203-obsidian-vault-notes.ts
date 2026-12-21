import type { Migration } from "./types";

export const migration: Migration = {
  version: 203,
  description:
    "Track Obsidian vault root and aliases on Documents, and keep prior readings of cited Units (#576)",
  sql: `
      -- Relative POSIX path of the nearest ancestor inside the Linked folder holding .obsidian
      -- ("" for the Linked folder root, NULL outside an Obsidian vault).
      ALTER TABLE documents ADD COLUMN vault_root TEXT;
      -- JSON array of YAML front matter aliases (alias / aliases) for vault notes.
      ALTER TABLE documents ADD COLUMN aliases TEXT;
      -- Keeps the pre-re-read Units of a cited Document version when its reading changes on the
      -- same file bytes (e.g. a vault linked before #576 re-read cleanly), so existing Citations
      -- keep their quote, place and check mark.
      ALTER TABLE document_pages ADD COLUMN prior_reading INTEGER NOT NULL DEFAULT 0;
    `,
};
