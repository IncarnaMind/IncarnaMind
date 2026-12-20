import type { Migration } from "./types";

export const migration: Migration = {
  version: 30,
  description: "Minds have a kind",
  // Checked in code, not here, so a Mind of a kind a newer version wrote still loads
  // (it is listed, and opens as "update to open"). Every Mind so far is a plain one.
  sql: `
      ALTER TABLE minds ADD COLUMN kind TEXT NOT NULL DEFAULT 'mind';
    `,
};
