import type { Migration } from "./types";

export const migration: Migration = {
  version: 203,
  description: "Add a second embedding slot on passages and documents for live index switches",
  sql: `
    ALTER TABLE passages ADD COLUMN embedding_b BLOB;
    ALTER TABLE documents ADD COLUMN embedding_model_b TEXT;
    ALTER TABLE documents ADD COLUMN embedding_dimensions_b INTEGER;
  `,
};
