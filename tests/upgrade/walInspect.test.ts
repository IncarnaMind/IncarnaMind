import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import {
  inspectWalCommit,
  migrationKillMoments,
  needsSeededMigrationWork,
  seedPendingTaskRuns,
} from "../../e2e/upgrade/walInspect";
import { taskMigrations } from "../../src/core/storage/taskMigrations";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "incarnamind-wal-inspect-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createSchema190Db(dir: string): string {
  const dbPath = join(dir, "incarnamind.db");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL) STRICT;
    INSERT INTO schema_migrations VALUES (190, '2026-01-01T00:00:00.000Z');
    PRAGMA user_version = 190;
    CREATE TABLE retained_versions (
      id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, owner_id TEXT NOT NULL,
      document_id TEXT NOT NULL, content_hash TEXT NOT NULL,
      page_from INTEGER, page_to INTEGER, location TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    ) STRICT;
    CREATE TABLE runs (
      id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, mind_id TEXT,
      input TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL,
      paused_reason TEXT, resets_at TEXT, ask TEXT, asks INTEGER NOT NULL DEFAULT 0,
      progress TEXT, problem TEXT, schedule_id TEXT,
      started_at TEXT NOT NULL, finished_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    ) STRICT;
    CREATE INDEX runs_unfinished ON runs (status) WHERE deleted_at IS NULL AND finished_at IS NULL;
    CREATE INDEX runs_by_finished_at ON runs (finished_at) WHERE deleted_at IS NULL AND finished_at IS NOT NULL;
  `);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return dbPath;
}

describe("upgrade WAL inspection and migration workload seeding", () => {
  test("inspectWalCommit distinguishes spilled uncommitted WAL frames from committed frames", () => {
    const dir = tempDir();
    const dbPath = createSchema190Db(dir);
    const walPath = `${dbPath}-wal`;

    const seeded = seedPendingTaskRuns(dir, 196, 1_500);
    expect(seeded).toEqual({ table: "runs", rows: 1_500 });

    const migration196 = taskMigrations.find((m) => m.version === 196);
    if (!migration196) throw new Error("Migration 196 missing.");

    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      db.exec("BEGIN IMMEDIATE");
      db.exec(migration196.sql);

      // Before COMMIT, SQLite has spilled megabytes of uncommitted frames (dbSize === 0).
      const beforeCommit = inspectWalCommit(walPath, 0);
      expect(beforeCommit).not.toBeNull();
      expect(beforeCommit?.size).toBeGreaterThan(2_000_000);
      expect(beforeCommit?.frames).toBeGreaterThan(400);
      expect(beforeCommit?.committedFrame).toBe(-1);

      db.exec(
        "INSERT INTO schema_migrations VALUES (196, '2026-01-01T00:00:01.000Z'); PRAGMA user_version = 196;",
      );
      db.exec("COMMIT");

      // After COMMIT, scanning forward from the previously checked frames finds the commit frame.
      const afterCommit = inspectWalCommit(walPath, beforeCommit?.frames ?? 0);
      expect(afterCommit).not.toBeNull();
      expect(afterCommit?.committedFrame).toBeGreaterThanOrEqual(beforeCommit?.frames ?? 0);

      const unfinished = db
        .prepare(
          "SELECT COUNT(*) AS n FROM runs WHERE kind IN ('research', 'comparison') AND finished_at IS NULL AND deleted_at IS NULL",
        )
        .get() as { n: number };
      expect(unfinished.n).toBe(0);
    } finally {
      db.close();
    }
  });

  test("seedPendingTaskRuns keeps schema version unchanged and skips once version 196 is applied", () => {
    const dir = tempDir();
    const dbPath = createSchema190Db(dir);

    expect(seedPendingTaskRuns(dir, 195, 10)).toBeNull();
    expect(seedPendingTaskRuns(dir, 196, 25)).toEqual({ table: "runs", rows: 25 });

    const walSize = (() => {
      try {
        return statSync(`${dbPath}-wal`).size;
      } catch {
        return 0;
      }
    })();
    expect(walSize).toBe(0);

    const db = new DatabaseSync(dbPath);
    try {
      const version = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
        v: number;
      };
      const userVersion = db.prepare("PRAGMA user_version").get() as { user_version: number };
      expect(version.v).toBe(190);
      expect(userVersion.user_version).toBe(190);
      db.exec("INSERT INTO schema_migrations VALUES (196, '2026-01-01T00:00:01.000Z')");
    } finally {
      db.close();
    }

    expect(seedPendingTaskRuns(dir, 196, 25)).toBeNull();
  });

  test("needsSeededMigrationWork requires both sufficient span and real uncommitted WAL spill", () => {
    expect(needsSeededMigrationWork(null, 0)).toBe(true);
    expect(needsSeededMigrationWork(1, 24_776)).toBe(true);
    // Windows 15.6 ms timer jitter can report 32 ms across a 10-page commit with only 56 B uncommitted.
    expect(needsSeededMigrationWork(32, 56)).toBe(true);
    expect(needsSeededMigrationWork(24, 5_000_000)).toBe(true);
    expect(needsSeededMigrationWork(25, 1_000_000)).toBe(false);
    expect(needsSeededMigrationWork(120, 15_000_000)).toBe(false);
  });

  test("migrationKillMoments spreads delays strictly inside preCommitMs without overshooting tiny spans", () => {
    expect(migrationKillMoments(120)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 30 },
      { name: "half", delayMs: 60 },
      { name: "three-quarters", delayMs: 90 },
    ]);
    expect(migrationKillMoments(4)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 1 },
      { name: "half", delayMs: 2 },
      { name: "three-quarters", delayMs: 3 },
    ]);
    expect(migrationKillMoments(1)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 0 },
      { name: "half", delayMs: 0 },
      { name: "three-quarters", delayMs: 0 },
    ]);
    expect(migrationKillMoments(0)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 0 },
      { name: "half", delayMs: 0 },
      { name: "three-quarters", delayMs: 0 },
    ]);
  });
});
