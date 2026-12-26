import type { Migration } from "./types";

export const migration: Migration = {
  version: 217,
  description:
    "Version Note search index rows so an upgrade reads Notes again without reading files",
  sql: `
      ALTER TABLE mind_block_reads ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
    `,
};
