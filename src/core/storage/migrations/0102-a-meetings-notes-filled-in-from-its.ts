import type { Migration } from "./types";

export const migration: Migration = {
  version: 102,
  description: "A Meeting's notes filled in from its Transcript after Stop (#142)",
  // JSON: the fill's state, mode, problem, and the ids of the Blocks it added, for Undo.
  // NULL before Stop.
  sql: `
      ALTER TABLE meetings ADD COLUMN fill TEXT;
    `,
};
