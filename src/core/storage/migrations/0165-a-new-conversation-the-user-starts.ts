import type { Migration } from "./types";

export const migration: Migration = {
  version: 165,
  description: "A new conversation the User starts in a Note's conversation, after a turn (#3765)",
  sql: `
      -- The User started a new conversation after this turn: the turns stay, and the next request
      -- begins a new one with the AI, which carries none of the turns before it.
      ALTER TABLE own_ai_turns ADD COLUMN new_after INTEGER NOT NULL DEFAULT 0;
      -- A new conversation the User started that no request has begun with the AI yet.
      ALTER TABLE own_ai_conversations ADD COLUMN anew INTEGER NOT NULL DEFAULT 0;
    `,
};
