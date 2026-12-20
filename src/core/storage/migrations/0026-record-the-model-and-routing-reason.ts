import type { Migration } from "./types";

export const migration: Migration = {
  version: 26,
  description: "Record the model and routing reason for Library classifications",
  sql: `ALTER TABLE document_groups ADD COLUMN classification_model TEXT;`,
};
