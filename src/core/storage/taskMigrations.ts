import type { Migration } from "./migrations";

export const taskMigrations: readonly Migration[] = [
  {
    version: 196,
    description:
      "Stop the Tasks an earlier version left unfinished, which nothing runs now (#4689)",
    sql: `
      -- A research or comparison Task left running or paused can never go on: it is stopped,
      -- and the Document versions it kept are released, so the clean-up can forget them. A kind
      -- this version doesn't know is left alone.
      UPDATE retained_versions
        SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE kind = 'task' AND deleted_at IS NULL
          AND owner_id IN (
            SELECT id FROM runs
            WHERE kind IN ('research', 'comparison')
              AND finished_at IS NULL AND deleted_at IS NULL
          );
      UPDATE runs
        SET status = 'stopped', paused_reason = NULL, ask = NULL,
          finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE kind IN ('research', 'comparison')
          AND finished_at IS NULL AND deleted_at IS NULL;
    `,
  },
];
