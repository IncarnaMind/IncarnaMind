import type { Migration } from "./types";

export const migration: Migration = {
  version: 173,
  description:
    "Keep each Note's results whose frame changed, so Home reads them without reading the Note (#3986)",
  sql: `
      -- The results of a Note that read otherwise now than what they were judged with (src/core/
      -- reframedResults.ts): a JSON object of what each would be judged with now, by the result's
      -- id. Worked out from the Note once it is stored; stored_key is a digest of the mind_updates
      -- rows it was worked out from and of what of the title frames, so a Note stored to since is
      -- worked out again. Each computer works out its own; no foreign key: a later sync may bring
      -- a Mind's content before its row.
      CREATE TABLE mind_reframed_results (
        id TEXT PRIMARY KEY NOT NULL,
        mind_id TEXT NOT NULL,
        stored_key TEXT NOT NULL,
        results TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX mind_reframed_results_by_mind
        ON mind_reframed_results (mind_id) WHERE deleted_at IS NULL;
    `,
};
