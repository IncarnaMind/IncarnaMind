import type { Migration } from "./types";

export const migration: Migration = {
  version: 172,
  description:
    "Record Linked-folder Documents a hand-over marked Not cited so a quit never strands the mark (#3860)",
  sql: `
      -- A Linked folder's Document whose Not cited mark a hand-over set, rather than the User:
      -- kept until the hand-over settles, is taken back, or the User changes the mark by hand,
      -- so a start after a quit tells it apart from the User's own choice.
      CREATE TABLE agent_file_not_cited (
        id TEXT PRIMARY KEY NOT NULL,
        document_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX agent_file_not_cited_live
        ON agent_file_not_cited (document_id) WHERE deleted_at IS NULL;
    `,
};
