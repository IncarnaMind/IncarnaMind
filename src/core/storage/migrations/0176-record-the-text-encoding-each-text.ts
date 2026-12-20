import type { Migration } from "./types";

export const migration: Migration = {
  version: 176,
  description: "Record the text encoding each text Document was decoded with (#4032)",
  sql: `
      -- Encoding label used to build a text/Markdown/CSV/HTML Document's Passages (#4032).
      -- NULL when none is recorded; the viewer then decodes in default order (BOM UTF-16, strict
      -- UTF-8, strict GB18030, else lossy UTF-8) so it always shows the same text as Passages.
      ALTER TABLE documents ADD COLUMN text_encoding TEXT;
    `,
};
