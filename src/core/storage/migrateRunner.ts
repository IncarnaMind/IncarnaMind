import { DataFromNewerVersionError } from "../errors";
import type { Database } from "./database";

export interface Migration {
  version: number;
  description: string;
  sql: string;
}

/**
 * Brings the database up to the latest schema: every migration in `list` that
 * isn't recorded as applied runs, in version order, in one transaction. A database
 * recording a migration this build doesn't know was written by a newer version of
 * IncarnaMind, and is refused. `ran` hears each version as it runs, before the
 * transaction commits.
 */
export function runMigrations(
  db: Database,
  list: readonly Migration[],
  ran?: (version: number) => void,
): void {
  list.forEach((migration, index) => {
    const previous = list[index - 1];
    if (previous && migration.version <= previous.version) {
      throw new Error(
        `Migration ${migration.version} comes after ${previous.version}: versions must increase.`,
      );
    }
  });

  const applied = appliedVersions(db, list);
  const known = new Set(list.map((migration) => migration.version));
  const unknown = [...applied].filter((version) => !known.has(version));
  if (unknown.length > 0) {
    throw new DataFromNewerVersionError(Math.max(...unknown));
  }

  const pending = list.filter((migration) => !applied.has(migration.version));
  if (pending.length === 0) return;

  db.transaction(() => {
    for (const migration of pending) {
      db.exec(migration.sql);
      db.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", [
        migration.version,
        new Date().toISOString(),
      ]);
      ran?.(migration.version);
    }
    const highest = db.get<{ v: number }>("SELECT max(version) AS v FROM schema_migrations")?.v;
    db.exec(`PRAGMA user_version = ${highest ?? 0}`);
  });
}

function appliedVersions(db: Database, list: readonly Migration[]): Set<number> {
  const exists = db.get(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  );
  if (!exists) {
    db.transaction(() => {
      db.exec(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL) STRICT",
      );
      const legacy = db.get<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0;
      const at = new Date().toISOString();
      for (const migration of list) {
        if (migration.version > legacy) break;
        db.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", [
          migration.version,
          at,
        ]);
      }
      if (legacy > (list.at(-1)?.version ?? 0)) {
        db.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", [legacy, at]);
      }
    });
  }
  return new Set(
    db.all<{ version: number }>("SELECT version FROM schema_migrations").map((row) => row.version),
  );
}
