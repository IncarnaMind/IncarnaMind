import type { Migration } from "./types";

export const migration: Migration = {
  version: 166,
  description: "Renew existing Note conversations so they pick up updated instructions (#3847)",
  sql: `
      -- Claude Code keeps the system prompt a conversation began with: conversations begun before
      -- these instructions changed keep the old prompt, so each live one begins anew once.
      UPDATE own_ai_conversations SET renewed = 1 WHERE deleted_at IS NULL;
    `,
};
