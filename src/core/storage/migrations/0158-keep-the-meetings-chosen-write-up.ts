import type { Migration } from "./types";

export const migration: Migration = {
  version: 158,
  description: "Keep the Meeting's chosen write-up template (#688)",
  sql: `
      ALTER TABLE meetings ADD COLUMN writeup_template_id TEXT;
      ALTER TABLE skills ADD COLUMN meeting_fill_uncovered INTEGER NOT NULL DEFAULT 1;
    `,
};
