import type { Migration } from "./types";

export const migration: Migration = {
  version: 90,
  description: "A Mind imported from Word keeps the file's look (#746)",
  sql: `
      -- WORD_LOOK_VERSION the look was read with; NULL for imports from before it was kept.
      -- Lets start-up find Minds needing it without loading each one.
      ALTER TABLE word_packages ADD COLUMN look_version INTEGER;
    `,
};
