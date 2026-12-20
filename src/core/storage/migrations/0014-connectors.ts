import type { Migration } from "./types";

export const migration: Migration = {
  version: 14,
  description: "Connectors",
  sql: `
      -- Connectors (MCP servers). transport: 'stdio' for a program on this
      -- computer (remote ones come later), checked in code. config is JSON
      -- without secrets: for stdio, { command, args, env }, where env lists
      -- only the names of the environment variables; their values are in the
      -- keychain, never here. Names are unique among live Connectors, ignoring case.
      CREATE TABLE connectors (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        transport TEXT NOT NULL,
        config TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX connectors_by_name ON connectors (name COLLATE NOCASE)
        WHERE deleted_at IS NULL;
    `,
};
