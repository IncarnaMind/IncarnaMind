import type { Migration } from "./types";

export const migration: Migration = {
  version: 110,
  description: "Outside-agent connections need new approval for the public alpha",
  sql: `
      UPDATE device_settings
      SET value = 'false', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE key = 'agentsEnabled' AND deleted_at IS NULL;
    `,
};
