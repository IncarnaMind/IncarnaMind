/**
 * Out-of-process SQLite inspection, migration/re-read kill harnesses, and data-folder helpers
 * for the upgrade pass. Every database inspection copies the file and its WAL/SHM companions to a
 * scratch directory first so killed or migrated snapshots are never altered before reopening.
 */

import { type ChildProcess, spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { copyFile, mkdtemp, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startLifecycleCopy, waitForHelpersToEnd } from "../lifecycle";
import { DATABASE_FILE } from "./layout";
import { type NoteRead, readNote } from "./notes";
import { inspectWalCommit } from "./walInspect";

const LOG_REL = join("logs", "incarnamind.log");

async function withDbCopy<T>(dataDir: string, use: (db: DatabaseSync) => T): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), "incarnamind-upgrade-inspect-"));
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

export interface SchemaState {
  schemaVersion: number;
  userVersion: number;
}

/** Reads the committed schema version and PRAGMA user_version from a closed data folder. */
export async function readSchemaVersion(dataDir: string): Promise<SchemaState> {
  return withDbCopy(dataDir, (db) => {
    const schemaRow = db
      .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations")
      .get() as { v: number } | undefined;
    const userRow = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
    return {
      schemaVersion: Number(schemaRow?.v ?? 0),
      userVersion: Number(userRow?.user_version ?? 0),
    };
  });
}

/** Reads every live Checkpoint's decoded content from `mind_checkpoints` on a closed data folder. */
export async function readCheckpointsFromDb(
  dataDir: string,
): Promise<Map<string, { mindId: string; reason: string; read: NoteRead }>> {
  return withDbCopy(dataDir, (db) => {
    const rows = db
      .prepare("SELECT id, mind_id, reason, data FROM mind_checkpoints WHERE deleted_at IS NULL")
      .all() as { id: string; mind_id: string; reason: string; data: Uint8Array }[];
    const out = new Map<string, { mindId: string; reason: string; read: NoteRead }>();
    for (const row of rows) {
      const bytes = new Uint8Array(row.data.buffer, row.data.byteOffset, row.data.byteLength);
      out.set(row.id, { mindId: row.mind_id, reason: row.reason, read: readNote(bytes) });
    }
    return out;
  });
}

/** Reads every live Mind's id from `minds` on a closed data folder. */
export async function readLiveMindIdsFromDb(dataDir: string): Promise<Set<string>> {
  return withDbCopy(dataDir, (db) => {
    const rows = db.prepare("SELECT id FROM minds WHERE deleted_at IS NULL").all() as {
      id: string;
    }[];
    return new Set(rows.map((row) => row.id));
  });
}

/** Reads every live Skill row's name from `skills` on a closed data folder (including unlisted general Skills). */
export async function readSkillNamesFromDb(dataDir: string): Promise<string[]> {
  return withDbCopy(dataDir, (db) => {
    const rows = db
      .prepare("SELECT name FROM skills WHERE deleted_at IS NULL ORDER BY name")
      .all() as { name: string }[];
    return rows.map((row) => row.name);
  });
}

/** Each live Document's id, kind and the version of the reading that made its Passages. */
export async function readVersions(
  dataDir: string,
): Promise<Map<string, { kind: string; version: number }>> {
  return withDbCopy(dataDir, (db) => {
    const rows = db
      .prepare(
        "SELECT id, kind, processing_version AS version FROM documents WHERE deleted_at IS NULL",
      )
      .all() as { id: string; kind: string; version: number }[];
    return new Map(rows.map((row) => [row.id, { kind: row.kind, version: Number(row.version) }]));
  });
}

export interface ReadingCounts {
  reading: number;
  extracting: number;
  queued: number;
}

/** How many live Documents are still queued or actively extracting in a closed data folder. */
export async function readReadingCounts(dataDir: string): Promise<ReadingCounts> {
  return withDbCopy(dataDir, (db) => {
    const rows = db
      .prepare(
        `SELECT status, COUNT(*) AS n FROM documents
         WHERE deleted_at IS NULL AND status IN ('queued', 'extracting')
         GROUP BY status`,
      )
      .all() as { status: string; n: number }[];
    let extracting = 0;
    let queued = 0;
    for (const row of rows) {
      if (row.status === "extracting") extracting = Number(row.n);
      else if (row.status === "queued") queued = Number(row.n);
    }
    return { reading: extracting + queued, extracting, queued };
  });
}

/** Counts unfinished `research`/`comparison` rows remaining in `runs` on a closed data folder. */
export async function countUnfinishedTaskRuns(dataDir: string): Promise<number> {
  return withDbCopy(dataDir, (db) => {
    const hasRuns = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'runs'")
      .get() as { ok: number } | undefined;
    if (!hasRuns) return 0;
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM runs
         WHERE kind IN ('research', 'comparison')
           AND finished_at IS NULL AND deleted_at IS NULL`,
      )
      .get() as { n: number } | undefined;
    return Number(row?.n ?? 0);
  });
}

/** Sorted top-level entry names inside `dir`. */
export async function topLevelEntries(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [])).sort();
}

function statSafe(path: string) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/** Reads a file's live byte length via an open handle so Windows NTFS reflects mid-write growth. */
function liveSizeSafe(path: string): number {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return 0;
  }
  try {
    return fstatSync(fd).size;
  } catch {
    return 0;
  } finally {
    closeSync(fd);
  }
}

async function readAppendedText(path: string, offset: number): Promise<string> {
  const info = await stat(path).catch(() => null);
  if (!info || info.size <= offset) return "";
  const handle = await open(path, "r");
  try {
    const length = info.size - offset;
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Parses `storage.migratedOffThread` `elapsedMs` from appended log text, if present. */
export function parseMigratedOffThreadMs(logText: string): number | null {
  const matches = [...logText.matchAll(/\bstorage\.migratedOffThread\b[^\n]*\belapsedMs=(\d+)/g)];
  const last = matches.at(-1);
  return last ? Number(last[1]) : null;
}

export interface CleanMigrationTiming {
  preCommitWalMs: number | null;
  walWindowMs: number | null;
  sawWalBytes: number;
  peakUncommittedWalBytes: number;
  migratedOffThreadMs: number | null;
}

/**
 * Watches `incarnamind.db-wal` and `logs/incarnamind.log` during `clean-en` startup, stopping the
 * pre-commit clock at the first committed WAL frame (`dbSize > 0`) so post-commit checkpointing
 * and later core startup writes never inflate the measured migration window.
 */
export function watchCleanMigration(dataDir: string) {
  const walPath = join(dataDir, `${DATABASE_FILE}-wal`);
  const logPath = join(dataDir, LOG_REL);
  const logOffset = statSafe(logPath)?.size ?? 0;
  let firstWalAt: number | null = null;
  let commitAt: number | null = null;
  let doneAt: number | null = null;
  let checkedFrames = 0;
  let sawWalBytes = 0;
  let peakUncommittedWalBytes = 0;

  const timer = setInterval(() => {
    const wal = inspectWalCommit(walPath, checkedFrames);
    if (wal && wal.size > 0) {
      if (firstWalAt === null) firstWalAt = performance.now();
      if (wal.size > sawWalBytes) sawWalBytes = wal.size;
      if (commitAt === null) {
        if (wal.committedFrame >= 0) {
          commitAt = performance.now();
        } else {
          if (wal.size > peakUncommittedWalBytes) peakUncommittedWalBytes = wal.size;
          checkedFrames = wal.frames;
        }
      }
    } else if (firstWalAt !== null && doneAt === null) {
      doneAt = performance.now();
      if (commitAt === null) commitAt = doneAt;
      clearInterval(timer);
    }
  }, 1);

  return {
    async finish(): Promise<CleanMigrationTiming> {
      clearInterval(timer);
      const appended = await readAppendedText(logPath, logOffset);
      const migratedOffThreadMs = parseMigratedOffThreadMs(appended);
      return {
        preCommitWalMs:
          firstWalAt !== null && commitAt !== null
            ? Math.max(0, Math.round(commitAt - firstWalAt))
            : null,
        walWindowMs:
          firstWalAt !== null && doneAt !== null
            ? Math.max(1, Math.round(doneAt - firstWalAt))
            : null,
        sawWalBytes,
        peakUncommittedWalBytes,
        migratedOffThreadMs,
      };
    },
  };
}

export interface MigrationWindowMeasurement {
  preCommitWalMs: number;
  peakUncommittedWalBytes: number;
  peakWalBytes: number;
  committedFrame: number;
}

/**
 * Measures the exact pre-commit WAL span (`firstWalAt` -> first WAL frame with `dbSize > 0`) on a
 * disposable restored copy so `killed-migration` spreads its kills strictly inside the real
 * uncommitted write window on this machine.
 */
export async function measureMigrationWindow(
  dataDir: string,
  home: string,
  extraEnv: Record<string, string>,
  stderrLogPath: string,
): Promise<MigrationWindowMeasurement> {
  const walPath = join(dataDir, `${DATABASE_FILE}-wal`);
  const shmPath = join(dataDir, `${DATABASE_FILE}-shm`);
  const copy = startLifecycleCopy(dataDir, home, [], extraEnv, stderrLogPath);
  const deadline = performance.now() + 90_000;
  let firstWalAt: number | null = null;
  let commitAt: number | null = null;
  let checkedFrames = 0;
  let peakUncommittedWalBytes = 0;
  let peakWalBytes = 0;
  let committedFrame = -1;

  try {
    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (copy.exitCode !== null || copy.signalCode !== null) {
          reject(
            new Error(
              `App exited before migration window finished (code=${copy.exitCode}, signal=${copy.signalCode}).`,
            ),
          );
          return;
        }
        if (performance.now() > deadline) {
          reject(new Error("Timed out measuring pre-commit migration WAL window."));
          return;
        }
        const wal = inspectWalCommit(walPath, checkedFrames);
        if (wal && wal.size > 0) {
          if (firstWalAt === null) firstWalAt = performance.now();
          if (wal.size > peakWalBytes) peakWalBytes = wal.size;
          if (wal.committedFrame >= 0) {
            commitAt = performance.now();
            committedFrame = wal.committedFrame;
            copy.kill("SIGKILL");
            resolve();
            return;
          }
          if (wal.size > peakUncommittedWalBytes) peakUncommittedWalBytes = wal.size;
          checkedFrames = wal.frames;
        } else if (firstWalAt !== null) {
          commitAt = performance.now();
          copy.kill("SIGKILL");
          resolve();
          return;
        }
        if (firstWalAt !== null || existsSync(shmPath)) setImmediate(tick);
        else setTimeout(tick, 2);
      };
      setTimeout(tick, 2);
    });
  } catch (error) {
    await killTree(copy, dataDir);
    const stderr = (await readFile(stderrLogPath, "utf8").catch(() => "")).slice(-1_500);
    throw new Error(`${String(error)}${stderr ? `\nstderr:\n${stderr}` : ""}`);
  }

  await killTree(copy, dataDir);
  return {
    preCommitWalMs:
      firstWalAt !== null && commitAt !== null
        ? Math.max(0, Math.round((commitAt - firstWalAt) * 10) / 10)
        : 0,
    peakUncommittedWalBytes,
    peakWalBytes,
    committedFrame,
  };
}

/** Terminates `copy` immediately with SIGKILL and cleans up any remaining Electron helpers. */
async function killTree(copy: ChildProcess, dataDir: string): Promise<void> {
  if (copy.exitCode === null && copy.signalCode === null) {
    try {
      copy.kill("SIGKILL");
    } catch {
      // Already exited.
    }
  }
  if (copy.exitCode === null && copy.signalCode === null) {
    await Promise.race([
      new Promise<void>((resolve) => copy.once("exit", () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
    ]);
  }
  const pid = copy.pid;
  if (pid !== undefined) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Process group already gone.
      }
    }
  }
  await waitForHelpersToEnd(dataDir, { timeout: 10_000 }).catch(() => undefined);
  await new Promise<void>((resolve) => setTimeout(resolve, 200));
}

export interface MigrationKillObservation {
  walBytesAtKill: number;
  walBytesAfterKill: number;
  elapsedAfterFirstWriteMs: number;
  triggeredBy: "wal" | "db";
}

/**
 * Launches this build without waiting for the core, watches `incarnamind.db` and its `-wal` file
 * externally, and kills the process `delayMs` after the first bytes appear.
 */
export async function killDuringMigration(
  dataDir: string,
  home: string,
  extraEnv: Record<string, string>,
  delayMs: number,
  stderrLogPath: string,
): Promise<MigrationKillObservation> {
  const dbPath = join(dataDir, DATABASE_FILE);
  const walPath = join(dataDir, `${DATABASE_FILE}-wal`);
  const shmPath = join(dataDir, `${DATABASE_FILE}-shm`);
  const dbBefore = statSafe(dbPath);
  const walBefore = liveSizeSafe(walPath);
  const copy = startLifecycleCopy(dataDir, home, [], extraEnv, stderrLogPath);
  const deadline = performance.now() + 90_000;
  let firstWriteAt: number | null = null;
  let triggeredBy: "wal" | "db" = "wal";
  let walBytesAtKill = 0;
  let elapsedAfterFirstWriteMs = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (copy.exitCode !== null || copy.signalCode !== null) {
          reject(
            new Error(
              `App exited before migration write was observed (code=${copy.exitCode}, signal=${copy.signalCode}).`,
            ),
          );
          return;
        }
        if (performance.now() > deadline) {
          reject(new Error("Timed out waiting for migration write to incarnamind.db / -wal."));
          return;
        }
        if (firstWriteAt === null) {
          const walNow = liveSizeSafe(walPath);
          const dbNow = statSafe(dbPath);
          if (walNow > walBefore) {
            firstWriteAt = performance.now();
            triggeredBy = "wal";
            if (delayMs <= 0) {
              walBytesAtKill = walNow;
              elapsedAfterFirstWriteMs = 0;
              copy.kill("SIGKILL");
              resolve();
              return;
            }
          } else if (
            dbNow &&
            dbBefore &&
            (dbNow.size !== dbBefore.size || dbNow.mtimeMs !== dbBefore.mtimeMs)
          ) {
            firstWriteAt = performance.now();
            triggeredBy = "db";
            if (delayMs <= 0) {
              walBytesAtKill = walNow;
              elapsedAfterFirstWriteMs = 0;
              copy.kill("SIGKILL");
              resolve();
              return;
            }
          }
        } else {
          const elapsed = performance.now() - firstWriteAt;
          if (elapsed >= delayMs) {
            walBytesAtKill = liveSizeSafe(walPath);
            elapsedAfterFirstWriteMs = Math.round(elapsed * 10) / 10;
            copy.kill("SIGKILL");
            resolve();
            return;
          }
          const remaining = delayMs - elapsed;
          if (remaining > 5) {
            setTimeout(tick, Math.floor(remaining / 2));
            return;
          }
        }
        if (firstWriteAt !== null || existsSync(shmPath)) setImmediate(tick);
        else setTimeout(tick, 2);
      };
      setTimeout(tick, 2);
    });
  } catch (error) {
    await killTree(copy, dataDir);
    const stderr = (await readFile(stderrLogPath, "utf8").catch(() => "")).slice(-1_500);
    throw new Error(`${String(error)}${stderr ? `\nstderr:\n${stderr}` : ""}`);
  }

  await killTree(copy, dataDir);
  const walBytesAfterKill = (await stat(walPath).catch(() => null))?.size ?? 0;
  return { walBytesAtKill, walBytesAfterKill, elapsedAfterFirstWriteMs, triggeredBy };
}

export interface RereadKillObservation {
  sawExtractingLog: boolean;
  elapsedMs: number;
}

function readAppendedSync(path: string, offset: number, size: number): string {
  const length = size - offset;
  if (length <= 0) return "";
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return "";
  }
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return "";
  } finally {
    closeSync(fd);
  }
}

/**
 * Launches this build without waiting for the core and kills it as soon as the activity log shows
 * an outdated Document entering `status=extracting` during pipeline re-read.
 */
export async function killDuringReread(
  dataDir: string,
  home: string,
  extraEnv: Record<string, string>,
  stderrLogPath: string,
): Promise<RereadKillObservation> {
  const logPath = join(dataDir, LOG_REL);
  let cursor = statSafe(logPath)?.size ?? 0;
  const started = performance.now();
  const copy = startLifecycleCopy(dataDir, home, [], extraEnv, stderrLogPath);
  const deadline = started + 90_000;
  let storageReadyAt: number | null = null;
  let sawExtractingLog = false;
  let tail = "";

  try {
    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (copy.exitCode !== null || copy.signalCode !== null) {
          reject(
            new Error(
              `App exited before re-read kill (code=${copy.exitCode}, signal=${copy.signalCode}).`,
            ),
          );
          return;
        }
        const sizeNow = statSafe(logPath)?.size ?? 0;
        if (sizeNow > cursor) {
          const chunk = readAppendedSync(logPath, cursor, sizeNow);
          cursor = sizeNow;
          const combined = tail + chunk;
          if (/\bdocument\.status\b[^\n]*\bstatus=extracting\b/.test(combined)) {
            sawExtractingLog = true;
            copy.kill("SIGKILL");
            resolve();
            return;
          }
          if (storageReadyAt === null && /\bcore\.startup\.storageReady\b/.test(combined)) {
            storageReadyAt = performance.now();
          }
          // Keep the trailing incomplete line across chunks.
          const lastNewline = combined.lastIndexOf("\n");
          tail = lastNewline === -1 ? combined.slice(-512) : combined.slice(lastNewline + 1);
        }
        // If storage came up and nothing started extracting within 5 s, stop and let the DB check
        // fail explicitly as "nothing was reading again".
        if (
          (storageReadyAt !== null && performance.now() - storageReadyAt > 5_000) ||
          performance.now() > deadline
        ) {
          copy.kill("SIGKILL");
          resolve();
          return;
        }
        setImmediate(tick);
      };
      setImmediate(tick);
    });
  } catch (error) {
    await killTree(copy, dataDir);
    const stderr = (await readFile(stderrLogPath, "utf8").catch(() => "")).slice(-1_500);
    throw new Error(`${String(error)}${stderr ? `\nstderr:\n${stderr}` : ""}`);
  }

  await killTree(copy, dataDir);
  return { sawExtractingLog, elapsedMs: Math.round(performance.now() - started) };
}
