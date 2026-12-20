import type { Migration } from "./types";

export const migration: Migration = {
  version: 187,
  description:
    "Each Passage's own non-overlapping keywords, so search counts and shows repeated overlap sentences once (#3989)",
  sql: `
      -- Non-overlapping text of each Passage (past what it repeats of the Passage before it),
      -- segmented as passages_fts is. Agent search pages count and select matching Passages here
      -- so an overlapping sentence is counted and shown once, while passages_fts keeps the full
      -- Passage text for cross-boundary retrieval and phrase candidate filtering (#3989).
      -- Derived local index, never synced; populated on insert and by upgradeKeywordIndex.
      CREATE VIRTUAL TABLE passages_own_fts USING fts5 (
        text,
        content = '',
        contentless_delete = 1,
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER passages_own_fts_soft_delete AFTER UPDATE OF deleted_at ON passages
      WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL BEGIN
        DELETE FROM passages_own_fts WHERE rowid = old.seq;
      END;
      CREATE TRIGGER passages_own_fts_delete AFTER DELETE ON passages WHEN old.deleted_at IS NULL BEGIN
        DELETE FROM passages_own_fts WHERE rowid = old.seq;
      END;
    `,
};
