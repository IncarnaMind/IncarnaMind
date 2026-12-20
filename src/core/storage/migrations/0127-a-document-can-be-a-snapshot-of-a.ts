import type { Migration } from "./types";

export const migration: Migration = {
  version: 127,
  description:
    "A Document can be a snapshot of a Mind, marked as the User's own note and never evidence for that Mind (#335)",
  sql: `
      -- The Mind whose snapshot this Document is: null for every other Document. Checks leave it
      -- out as evidence for that Mind, and the interface marks it "Your note".
      ALTER TABLE documents ADD COLUMN your_note_mind_id TEXT;
      -- When the snapshot was last taken, ISO 8601: what its Citation is dated.
      ALTER TABLE documents ADD COLUMN your_note_at TEXT;
      -- A Mind has one snapshot: saveMindAsSource updates the one it finds. The index is not
      -- unique, so Undo can always put a removed snapshot back.
      CREATE INDEX documents_by_your_note_mind ON documents (your_note_mind_id)
        WHERE your_note_mind_id IS NOT NULL AND deleted_at IS NULL;
    `,
};
