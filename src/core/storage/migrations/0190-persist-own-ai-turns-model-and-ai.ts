import type { Migration } from "./types";

export const migration: Migration = {
  version: 190,
  description: "Persist own_ai_turns.model and ai_use.check_request (#4303)",
  sql: "ALTER TABLE own_ai_turns ADD COLUMN model TEXT;\nALTER TABLE ai_use ADD COLUMN check_request TEXT;",
};
