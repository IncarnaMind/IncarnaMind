import type { Migration } from "./types";

export const migration: Migration = {
  version: 204,
  description: "Track Obsidian vault root and aliases on Markdown Documents (#576)",
  sql: `
    ALTER TABLE documents ADD COLUMN vault_root TEXT;
    ALTER TABLE documents ADD COLUMN aliases TEXT;
  `,
};
