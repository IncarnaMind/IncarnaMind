import type { Migration } from "./types";

export const migration: Migration = {
  version: 106,
  description: "Remote Connector transport and header names (#1995)",
  sql: `
      UPDATE connectors
      SET config = json_set(config, '$.connection', 'http', '$.headers', json('[]'))
      WHERE transport = 'http' AND json_valid(config);
    `,
};
