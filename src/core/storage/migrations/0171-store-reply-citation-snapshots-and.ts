import type { Migration } from "./types";

export const migration: Migration = {
  version: 171,
  description: "Store reply citation snapshots and reply check documents on own-AI turns",
  sql: `
      ALTER TABLE own_ai_turns ADD COLUMN reply_citations TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE own_ai_turns ADD COLUMN check_doc BLOB;
    `,
};
