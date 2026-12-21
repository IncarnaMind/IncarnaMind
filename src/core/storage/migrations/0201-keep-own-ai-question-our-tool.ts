import type { Migration } from "./types";

export const migration: Migration = {
  version: 201,
  description: "Keep plain-words Tool metadata on open questions across restarts (#4862)",
  sql: `
      -- Stores the validated NoteActionOurTool JSON for questions on IncarnaMind's own Tools so a
      -- question left open when IncarnaMind closes keeps its plain words after a restart.
      ALTER TABLE own_ai_questions ADD COLUMN our_tool TEXT;
    `,
};
