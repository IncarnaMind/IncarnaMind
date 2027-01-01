import type { Migration } from "./types";

export const migration: Migration = {
  version: 213,
  description: "The words in Notes' conversations, for ⌘K (#5129)",
  sql: `
      -- Each live turn of own_ai_turns, and whether its words are in the keyword index as they are
      -- now (src/core/noteConversationSearch.ts). Derived on this computer, so never synced. Those
      -- from before this migration are read in the background, not here: their words are many.
      CREATE TABLE own_ai_turn_words (
        seq INTEGER PRIMARY KEY, -- the keyword index's rowid
        turn_id TEXT NOT NULL UNIQUE,
        is_read INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX own_ai_turn_words_unread ON own_ai_turn_words (seq) WHERE is_read = 0;

      -- As for the Blocks of Minds (migration 83): only the index is stored, not the words.
      CREATE VIRTUAL TABLE own_ai_turns_fts USING fts5 (
        text,
        content = '',
        contentless_delete = 1,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      INSERT INTO own_ai_turn_words (turn_id) SELECT id FROM own_ai_turns WHERE deleted_at IS NULL;

      CREATE TRIGGER own_ai_turn_words_added AFTER INSERT ON own_ai_turns
      WHEN new.deleted_at IS NULL BEGIN
        INSERT INTO own_ai_turn_words (turn_id) VALUES (new.id);
      END;
      CREATE TRIGGER own_ai_turn_words_changed AFTER UPDATE OF request, reply ON own_ai_turns
      WHEN new.deleted_at IS NULL
        AND (new.request IS NOT old.request OR new.reply IS NOT old.reply) BEGIN
        DELETE FROM own_ai_turns_fts
        WHERE rowid = (SELECT seq FROM own_ai_turn_words WHERE turn_id = new.id);
        UPDATE own_ai_turn_words SET is_read = 0 WHERE turn_id = new.id;
      END;
      -- Whatever deletes a turn takes its words out in the same statement.
      CREATE TRIGGER own_ai_turn_words_soft_delete AFTER UPDATE OF deleted_at ON own_ai_turns
      WHEN new.deleted_at IS NOT NULL BEGIN
        DELETE FROM own_ai_turn_words WHERE turn_id = new.id;
      END;
      -- A discarded request brought back with Undo.
      CREATE TRIGGER own_ai_turn_words_restored AFTER UPDATE OF deleted_at ON own_ai_turns
      WHEN old.deleted_at IS NOT NULL AND new.deleted_at IS NULL BEGIN
        INSERT INTO own_ai_turn_words (turn_id) VALUES (new.id);
      END;
      CREATE TRIGGER own_ai_turn_words_delete AFTER DELETE ON own_ai_turns BEGIN
        DELETE FROM own_ai_turn_words WHERE turn_id = old.id;
      END;
      CREATE TRIGGER own_ai_turns_fts_delete AFTER DELETE ON own_ai_turn_words BEGIN
        DELETE FROM own_ai_turns_fts WHERE rowid = old.seq;
      END;
    `,
};
