/**
 * Pure Node/SQLite WAL inspection and migration-workload helpers for the upgrade pass (#4094).
 * Separated from `inspect.ts` (which imports Playwright lifecycle helpers) so unit tests can
 * verify WAL commit-frame detection, kill-moment spacing, and migration workload seeding directly.
 */

import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DATABASE_FILE = "incarnamind.db";
const WAL_HEADER_BYTES = 32;
const WAL_FRAME_HEADER_BYTES = 24;
const WAL_MAGIC_LE = 0x377f0682;
const WAL_MAGIC_BE = 0x377f0683;

/**
 * Unfinished `runs` rows seeded on `killed-migration`'s private staging copy when the pending
 * migrations dirty too few pages on their own to spill SQLite's page cache before COMMIT (#4094).
 * 6,000 rows × ~3.5 KB (~25 MB, ~6,000 pages) is ~12× SQLite's default 2,000 KiB cache, giving
 * migration 196 ~80–250 ms of real uncommitted WAL writes before COMMIT.
 */
export const MIGRATION_WORK_ROWS = 6_000;
const MIGRATION_WORK_PAYLOAD_BYTES = 3_500;
export const TASK_STOP_MIGRATION_VERSION = 196;
export const MIN_PRECOMMIT_MS = 25;
export const MIN_PRECOMMIT_UNCOMMITTED_BYTES = 1_000_000;

/**
 * Whether `clean-en`'s migration needs seeded work on `killed-migration`'s staging copy.
 * Requires both a measurable pre-commit span (`>= 25 ms`) and real cache spill (`>= 1 MB` of
 * uncommitted WAL frames) so coarse OS timer ticks on a 10-page commit (e.g. Windows 15.6 ms
 * `setInterval` seeing 56 B across 32 ms) never skip seeding.
 */
export function needsSeededMigrationWork(
  preCommitWalMs: number | null,
  peakUncommittedWalBytes: number,
): boolean {
  return (
    preCommitWalMs === null ||
    preCommitWalMs < MIN_PRECOMMIT_MS ||
    peakUncommittedWalBytes < MIN_PRECOMMIT_UNCOMMITTED_BYTES
  );
}

export interface WalInspectResult {
  size: number;
  frames: number;
  /** 0-based index of the first valid commit frame (`dbSize > 0`), or `-1` while uncommitted. */
  committedFrame: number;
}

/**
 * Reads a SQLite WAL file's header and frame headers without opening SQLite or acquiring locks.
 * Uses `openSync` + `fstatSync` so live size is observed even on Windows NTFS mid-write.
 * Checks each frame's `salt1`/`salt2` against the WAL header so stale frames from an earlier WAL
 * generation are never mistaken for a commit.
 */
export function inspectWalCommit(walPath: string, fromFrame = 0): WalInspectResult | null {
  let fd: number;
  try {
    fd = openSync(walPath, "r");
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    if (size < WAL_HEADER_BYTES) return { size, frames: 0, committedFrame: -1 };
    const header = Buffer.allocUnsafe(WAL_HEADER_BYTES);
    if (readSync(fd, header, 0, WAL_HEADER_BYTES, 0) < WAL_HEADER_BYTES) {
      return { size, frames: 0, committedFrame: -1 };
    }
    const magic = header.readUInt32BE(0);
    if (magic !== WAL_MAGIC_LE && magic !== WAL_MAGIC_BE) {
      return { size, frames: 0, committedFrame: -1 };
    }
    const pageSize = header.readUInt32BE(8);
    if (pageSize < 512 || pageSize > 65_536) {
      return { size, frames: 0, committedFrame: -1 };
    }
    const salt1 = header.readUInt32BE(16);
    const salt2 = header.readUInt32BE(20);
    const frameSize = WAL_FRAME_HEADER_BYTES + pageSize;
    const totalFrames = Math.floor((size - WAL_HEADER_BYTES) / frameSize);
    const frameHeader = Buffer.allocUnsafe(16);
    const start = Math.max(0, fromFrame);
    for (let frame = start; frame < totalFrames; frame++) {
      const offset = WAL_HEADER_BYTES + frame * frameSize;
      if (readSync(fd, frameHeader, 0, 16, offset) < 16) {
        return { size, frames: frame, committedFrame: -1 };
      }
      if (frameHeader.readUInt32BE(8) !== salt1 || frameHeader.readUInt32BE(12) !== salt2) {
        return { size, frames: frame, committedFrame: -1 };
      }
      if (frameHeader.readUInt32BE(4) > 0) {
        return { size, frames: frame + 1, committedFrame: frame };
      }
    }
    return { size, frames: totalFrames, committedFrame: -1 };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export interface MigrationKillMoment {
  name: "first-wal" | "quarter" | "half" | "three-quarters";
  delayMs: number;
}

/**
 * Computes four kill moments spread strictly inside the measured pre-commit WAL span (`0%`, `25%`,
 * `50%`, `75%`). Unlike the old `Math.max(4, span)` clamp, tiny spans never push delayed kills
 * past the commit boundary.
 */
export function migrationKillMoments(preCommitMs: number): readonly MigrationKillMoment[] {
  const span = Math.max(0, Math.round(preCommitMs));
  const at = (fraction: number) => {
    if (span <= 1) return 0;
    return Math.min(span - 1, Math.max(0, Math.round(span * fraction)));
  };
  return [
    { name: "first-wal", delayMs: 0 },
    { name: "quarter", delayMs: at(0.25) },
    { name: "half", delayMs: at(0.5) },
    { name: "three-quarters", delayMs: at(0.75) },
  ];
}

export interface SeededMigrationWork {
  table: "runs";
  rows: number;
}

/**
 * Seeds unfinished `research` task rows in `runs` on a closed staging database when migration 196
 * is still pending (`schemaVersion < 196 <= targetSchemaVersion`), so the real migration
 * transaction dirties enough pages to spill uncommitted WAL frames before COMMIT. Leaves
 * `schema_migrations` and `PRAGMA user_version` untouched and checkpoints `-wal` back to 0 bytes.
 */
export function seedPendingTaskRuns(
  dataDir: string,
  targetSchemaVersion: number,
  rows = MIGRATION_WORK_ROWS,
): SeededMigrationWork | null {
  if (targetSchemaVersion < TASK_STOP_MIGRATION_VERSION || rows <= 0) return null;
  const dbPath = join(dataDir, DATABASE_FILE);
  const db = new DatabaseSync(dbPath);
  try {
    const schemaRow = db
      .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations")
      .get() as { v: number } | undefined;
    const currentVersion = Number(schemaRow?.v ?? 0);
    if (currentVersion >= TASK_STOP_MIGRATION_VERSION) return null;
    const hasRuns = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'runs'")
      .get() as { ok: number } | undefined;
    if (!hasRuns) return null;

    const now = "2026-01-01T00:00:00.000Z";
    const payload = JSON.stringify({ pad: "x".repeat(MIGRATION_WORK_PAYLOAD_BYTES) });
    const insert = db.prepare(
      `INSERT INTO runs (id, kind, input, status, started_at, created_at, updated_at)
       VALUES (?, 'research', ?, 'paused', ?, ?, ?)`,
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      for (let i = 0; i < rows; i++) {
        insert.run(randomUUID(), payload, now, now, now);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return { table: "runs", rows };
  } finally {
    db.close();
  }
}
