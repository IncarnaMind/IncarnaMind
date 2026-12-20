import type { Migration } from "./types";

export const migration: Migration = {
  version: 193,
  description:
    "Persist structured Fix and composed request data on own_ai_turns so Not sent requests resend whole (#822)",
  sql: "ALTER TABLE own_ai_turns ADD COLUMN request_payload TEXT;",
};
