import type { Migration } from "./migrations";

export const noteMigrations: readonly Migration[] = [
  {
    version: 195,
    description:
      "Mark a Note discarded because its tab closed before anything was put in it (#1337)",
    // Set beside deleted_at, so it never shows, Recently deleted included; the next start purges it.
    sql: "ALTER TABLE minds ADD COLUMN discarded_at TEXT;",
  },
];
