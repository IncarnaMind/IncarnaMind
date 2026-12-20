import type { Migration } from "./types";

export const migration: Migration = {
  version: 99,
  description: "A Document waiting out a rate limit keeps when it resumes (#1127)",
  // ISO 8601 UTC, beside the error kind and message the tagging state already keeps; NULL when
  // the error carries no time.
  sql: `
      ALTER TABLE documents ADD COLUMN tagging_error_resets_at TEXT;
    `,
};
