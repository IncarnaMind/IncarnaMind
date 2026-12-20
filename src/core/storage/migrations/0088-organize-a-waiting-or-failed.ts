import type { Migration } from "./types";

export const migration: Migration = {
  version: 88,
  description: "Organize: a waiting or failed Document's problem as a wording (#654)",
  sql: `
      -- The problem in error_message as a key of the dictionary and its values (JSON), so the
      -- window says it in the interface language; NULL when the core gave only its sentence.
      ALTER TABLE document_groups ADD COLUMN error_wording TEXT;
    `,
};
