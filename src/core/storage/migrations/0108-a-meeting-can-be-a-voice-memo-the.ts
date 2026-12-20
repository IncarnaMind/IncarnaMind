import type { Migration } from "./types";

export const migration: Migration = {
  version: 108,
  description: "A Meeting can be a voice memo, the User alone (#1568)",
  sql: `
      ALTER TABLE meetings ADD COLUMN kind TEXT NOT NULL DEFAULT 'meeting'
        CHECK (kind IN ('meeting', 'memo'));
    `,
};
