import type { Migration } from "./types";

export const migration: Migration = {
  version: 199,
  description:
    "Renew existing Note conversations so they pick up files-only marker instructions (#4392)",
  sql: `
      -- Claude Code keeps the system prompt a conversation began with (ADR-0034): conversations
      -- begun before the files-only and Note text marker switch keep the old prompt, so each live
      -- one begins anew once while keeping its stored conversation records.
      UPDATE own_ai_conversations SET renewed = 1 WHERE deleted_at IS NULL;
    `,
};
