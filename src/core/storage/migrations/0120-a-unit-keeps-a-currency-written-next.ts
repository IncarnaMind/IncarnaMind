import type { Migration } from "./types";

export const migration: Migration = {
  version: 120,
  description:
    "A Unit keeps a currency written next to a scale in its text before running headers were stripped (#1001)",
  sql: `
      -- A PDF's running header such as "(£'000)" repeats on its pages and is stripped before the
      -- pages are stored. The marker found before the strip keeps it, so a later calculation can
      -- refuse to read a bare number under a Document that scales its amounts anywhere (#1001).
      ALTER TABLE document_pages ADD COLUMN scale_marker TEXT;
    `,
};
