import type { Migration } from "./types";

export const migration: Migration = {
  version: 119,
  description: "A workbook is read with its hidden sheets when the User asks (#740)",
  sql: `
      -- A workbook's hidden and very hidden sheets are left out of its text by default (#740).
      -- Set, it is read again with them, and every later version of it too.
      ALTER TABLE documents ADD COLUMN read_hidden_sheets INTEGER NOT NULL DEFAULT 0;
    `,
};
