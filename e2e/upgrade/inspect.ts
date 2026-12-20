/**
 * Out-of-process SQLite inspection, migration/re-read kill harnesses, and data-folder helpers
 * for the upgrade pass. Every database inspection copies the file and its WAL/SHM companions to a
 * scratch directory first so killed or migrated snapshots are never altered before reopening.
 */

import { type ChildProcess, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { copyFile, mkdtemp, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startLifecycleCopy, waitForHelpersToEnd } from "../lifecycle";
import { DATABASE_FILE } from "./layout";
import { type NoteRead, readNote } from "./notes";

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
export async function readCheckpointsFromDb(dataDir: string): Promise<Map<string, NoteRead>> {
  return withDbCopy(dataDir, (db) => {
    const rows = db
      .prepare("SELECT id, data FROM mind_checkpoints WHERE deleted_at IS NULL")
      .all() as { id: string; data: Uint8Array }[];
    const out = new Map<string, NoteRead>();
    for (const row of rows) {
      const bytes = new Uint8Array(row.data.buffer, row.data.byteOffset, row.data.byteLength);
      out.set(row.id, readNote(bytes));
    }
    return out;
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
  walWindowMs: number | null;
  sawWalBytes: number;
  migratedOffThreadMs: number | null;
}

/**
 * Watches `incarnamind.db-wal` and `logs/incarnamind.log` during `clean-en` startup so
 * `killed-migration` can spread its later kills across the real time the migration took.
 */
export function watchCleanMigration(dataDir: string) {
  const walPath = join(dataDir, `${DATABASE_FILE}-wal`);
  const logPath = join(dataDir, LOG_REL);
  const logOffset = statSafe(logPath)?.size ?? 0;
  let firstWalAt: number | null = null;
  let doneAt: number | null = null;
  let sawWalBytes = 0;

  const timer = setInterval(() => {
    const walSize = statSafe(walPath)?.size ?? 0;
    if (walSize > 0) {
      if (firstWalAt === null) firstWalAt = performance.now();
      if (walSize > sawWalBytes) sawWalBytes = walSize;
    } else if (firstWalAt !== null && doneAt === null) {
      doneAt = performance.now();
      clearInterval(timer);
    }
  }, 1);

  return {
    async finish(): Promise<CleanMigrationTiming> {
      clearInterval(timer);
      const appended = await readAppendedText(logPath, logOffset);
      const migratedOffThreadMs = parseMigratedOffThreadMs(appended);
      return {
        walWindowMs:
          firstWalAt !== null && doneAt !== null
            ? Math.max(1, Math.round(doneAt - firstWalAt))
            : null,
        sawWalBytes,
        migratedOffThreadMs,
      };
    },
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
  const dbBefore = statSafe(dbPath);
  const walBefore = statSafe(walPath)?.size ?? 0;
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
        const walNow = statSafe(walPath)?.size ?? 0;
        const dbNow = statSafe(dbPath);
        if (firstWriteAt === null) {
          if (walNow > walBefore) {
            firstWriteAt = performance.now();
            triggeredBy = "wal";
          } else if (
            dbNow &&
            dbBefore &&
            (dbNow.size !== dbBefore.size || dbNow.mtimeMs !== dbBefore.mtimeMs)
          ) {
            firstWriteAt = performance.now();
            triggeredBy = "db";
          }
        }
        if (firstWriteAt !== null) {
          const elapsed = performance.now() - firstWriteAt;
          if (elapsed >= delayMs) {
            walBytesAtKill = walNow;
            elapsedAfterFirstWriteMs = Math.round(elapsed * 10) / 10;
            copy.kill("SIGKILL");
            resolve();
            return;
          }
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
