import type { Migration } from "./types";

export const migration: Migration = {
  version: 211,
  description: "Keep when a Note was last written apart from when it was filed",
  // edited_at: the date the User sees and sorts by.
  // updated_at moves with every change to the row, filing and deleting too, as a sync needs.
  sql: `
      ALTER TABLE minds ADD COLUMN edited_at TEXT;
      UPDATE minds SET edited_at = updated_at;
    `,
};
