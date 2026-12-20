import type { Migration } from "./types";

export const migration: Migration = {
  // 41, 43 and 44 are reserved by work in progress.
  version: 45,
  description: "Conversations: the assistant's own history, kept per Folder (ADR-0017)",
  // No foreign keys: a later sync may bring a message before its conversation, or a
  // conversation before its Folder or the Mind a Question was asked from.
  sql: `
      -- A conversation of the assistant. title is the one the User typed ('' for none);
      -- auto_title is its name from what was asked (the first Question, cut). folder_id is the
      -- in-app Folder (library_groups) it belongs to, NULL: Not in a Folder. Deleting a Folder
      -- sets it back to NULL, recorded in deleted_folder_items as item_kind 'conversation'.
      -- purged_at: when it was deleted permanently, its messages and titles dropped; the row
      -- stays as its tombstone.
      CREATE TABLE conversations (
        seq INTEGER PRIMARY KEY, -- local key for the keyword index only
        id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        auto_title TEXT NOT NULL DEFAULT '',
        folder_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        purged_at TEXT
      ) STRICT;
      CREATE INDEX conversations_by_folder ON conversations (folder_id) WHERE deleted_at IS NULL;
      CREATE INDEX conversations_by_updated_at ON conversations (updated_at) WHERE deleted_at IS NULL;
      CREATE INDEX conversations_by_deleted_at ON conversations (deleted_at)
        WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

      -- Its messages, in order of position (given on the computer that adds one; a sync that
      -- brings two at one position orders them by created_at, then id). kind: 'question' |
      -- 'answer', checked in code, so a kind a newer version writes is skipped. A Question
      -- keeps its text, the Mind in focus when it was asked (asked_from_mind_id, NULL: none),
      -- its Search scope (JSON { folderIds, tagIds, documentIds }, NULL: none), the model
      -- picked (provider_id, model_id, NULL: the default) and the Skill forced on it. An
      -- Answer keeps its Question (question_id), its text (Markdown with a Citation marker
      -- "[^n]" where each Citation goes), its Citations (a JSON array, each with its marker),
      -- the model that wrote it, status ('streaming' | 'done' | 'stopped' | 'failed', checked
      -- in code), why it failed, how the model cited and its Tool calls (a JSON array).
      CREATE TABLE conversation_messages (
        seq INTEGER PRIMARY KEY, -- local key for the keyword index only
        id TEXT NOT NULL UNIQUE,
        conversation_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        kind TEXT NOT NULL,
        question_id TEXT,
        text TEXT NOT NULL,
        asked_from_mind_id TEXT,
        scope TEXT,
        provider_id TEXT,
        model_id TEXT,
        forced_skill TEXT,
        status TEXT,
        error_kind TEXT,
        error_message TEXT,
        citation_support TEXT,
        citations TEXT NOT NULL DEFAULT '[]',
        tool_calls TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE INDEX conversation_messages_by_conversation
        ON conversation_messages (conversation_id, position) WHERE deleted_at IS NULL;

      -- Keyword indexes, as for Passages (migration 10): the words of each conversation's name
      -- and of each message's text, segmented by the core; rowid is the row's seq. Only the
      -- index is stored.
      CREATE VIRTUAL TABLE conversations_fts USING fts5 (
        text,
        content = '',
        contentless_delete = 1,
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE VIRTUAL TABLE conversation_messages_fts USING fts5 (
        text,
        content = '',
        contentless_delete = 1,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      -- Conversations are no longer Minds of kind 'chat' (ADR-0017). Nothing made one, but
      -- any that exists becomes a plain Mind rather than one this version can't open.
      UPDATE minds SET kind = 'mind' WHERE kind = 'chat';
    `,
};
