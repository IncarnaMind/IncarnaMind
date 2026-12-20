import type { Migration } from "./types";

export const migration: Migration = {
  version: 199,
  description: "Remember whether the indexed version of a workbook read its hidden sheets (#3963)",
  sql: `
      -- Separates a hidden sheet left out because hidden sheets are off from the User turning
      -- hidden-sheet reading off after an earlier version indexed them (#3963).
      ALTER TABLE documents ADD COLUMN indexed_read_hidden_sheets INTEGER NOT NULL DEFAULT 0;
      UPDATE documents SET indexed_read_hidden_sheets = 1 WHERE read_hidden_sheets = 1;
    `,
};
