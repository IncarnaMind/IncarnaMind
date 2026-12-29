/**
 * Schema-migration checks for the upgrade pass. Imports only `src/core/storage/migrations` so it
 * runs cleanly both in the current build (`open.upgrade.ts`) and in earlier release checkouts
 * (`refuse.upgrade.ts`), without pulling in any ESM-only document-processing modules.
 */

import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "../../src/core/storage/migrations";

const DATABASE_FILE = "incarnamind.db";

export async function withDbCopy<T>(dataDir: string, use: (db: DatabaseSync) => T): Promise<T> {
  const dbPath = join(dataDir, DATABASE_FILE);
  if (!existsSync(dbPath)) {
    throw new Error(`Missing database in ${dataDir}: ${dbPath}`);
  }
  const scratch = await mkdtemp(join(tmpdir(), "incarnamind-upgrade-pending-"));
  try {
    const copied = join(scratch, DATABASE_FILE);
    for (const suffix of ["", "-wal", "-shm"]) {
      const source = join(dataDir, `${DATABASE_FILE}${suffix}`);
      if (existsSync(source)) await copyFile(source, join(scratch, `${DATABASE_FILE}${suffix}`));
    }
    const db = new DatabaseSync(copied);
    try {
      return use(db);
    } finally {
      db.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

function readAppliedVersions(db: DatabaseSync): number[] {
  const hasMigrationsTable =
    db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      )
      .get() !== undefined;
  if (hasMigrationsTable) {
    const rows = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as {
      version: number;
    }[];
    return rows.map((row) => Number(row.version));
  }
  const legacy = Number(
    (db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined)
      ?.user_version ?? 0,
  );
  if (legacy <= 0) return [];
  const applied = migrations.map((m) => m.version).filter((v) => v <= legacy);
  if (legacy > (migrations.at(-1)?.version ?? 0)) applied.push(legacy);
  return applied;
}

export interface PendingMigrations {
  due: boolean;
  appliedMax: number;
  targetMax: number;
  pending: number[];
}

/** Whether `dataDir` has any schema migrations in this build that have not been applied yet. */
export async function pendingMigrations(dataDir: string): Promise<PendingMigrations> {
  return withDbCopy(dataDir, (db) => {
    const applied = readAppliedVersions(db);
    const appliedSet = new Set(applied);
    const pending = migrations.map((m) => m.version).filter((v) => !appliedSet.has(v));
    return {
      due: pending.length > 0,
      appliedMax: applied.length > 0 ? Math.max(...applied) : 0,
      targetMax: migrations.at(-1)?.version ?? 0,
      pending,
    };
  });
}

export interface UnknownMigrations {
  shouldRefuse: boolean;
  appliedMax: number;
  knownMax: number;
  unknown: number[];
}

/**
 * Whether this build must refuse `dataDir` because it records schema migrations this build does
 * not know (matching `migrate()` in `src/core/storage/migrate.ts`).
 */
export async function unknownMigrations(dataDir: string): Promise<UnknownMigrations> {
  return withDbCopy(dataDir, (db) => {
    const applied = readAppliedVersions(db);
    const known = new Set(migrations.map((m) => m.version));
    const unknown = applied.filter((v) => !known.has(v));
    return {
      shouldRefuse: unknown.length > 0,
      appliedMax: applied.length > 0 ? Math.max(...applied) : 0,
      knownMax: migrations.at(-1)?.version ?? 0,
      unknown,
    };
  });
}
