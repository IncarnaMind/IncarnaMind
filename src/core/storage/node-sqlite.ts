import { DatabaseSync, type StatementSync } from "node:sqlite";
import { isRecord } from "../errors";
import type { Database, SqlValue } from "./database";

const WAL = "PRAGMA journal_mode = WAL";

const SQLITE_ERROR_CODE = "ERR_SQLITE_ERROR";
const SQLITE_BUSY = 5;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/** How long a write waits for another program to let go of the database. */
const WAIT_MS = 5_000;
const BACKGROUND_WAIT_MS = 500;

const realFileOf = (file: string): string | null =>
  file === ":memory:" || file.startsWith("file::memory:") ? null : file;

/** Attaches the database's real file path to a SQLite failure so callers can name it without guessing (#2008). */
function attachPath(error: unknown, file: string | null): unknown {
  if (
    file !== null &&
    isRecord(error) &&
    error.code === SQLITE_ERROR_CODE &&
    typeof error.path !== "string"
  ) {
    try {
      Object.defineProperty(error, "path", { value: file, configurable: true });
    } catch {
      // Leave non-extensible errors as thrown.
    }
  }
  return error;
}

const errcodeOf = (error: unknown) =>
  isRecord(error) && typeof error.errcode === "number" ? error.errcode : undefined;

/** Whether SQLite failed because another process holds a lock on the database (any SQLITE_BUSY). */
export function heldByAnotherProcess(error: unknown): boolean {
  const errcode = errcodeOf(error);
  return errcode !== undefined && (errcode & 0xff) === SQLITE_BUSY;
}

/** Whether SQLite failed because the database's own pages are damaged, or it is no database at all. */
export function databaseDamaged(error: unknown): boolean {
  const code = (errcodeOf(error) ?? 0) & 0xff;
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB;
}

/**
 * The `node:sqlite` adapter for the storage port. `node:sqlite` ships with
 * Electron's Node (24), so it needs no native module build.
 */
export function openNodeSqlite(file: string): Database {
  const dbFile = realFileOf(file);
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file);
  } catch (error) {
    throw attachPath(error, dbFile);
  }
  try {
    setUp(db);
  } catch (error) {
    db.close();
    throw attachPath(error, dbFile);
  }

  const reads = new Map<string, StatementSync>();
  const rowReads = new Map<string, StatementSync>();
  const writes = new Map<string, StatementSync>();
  const prepare = (sql: string, cache: Map<string, StatementSync>): StatementSync => {
    let statement = cache.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      // run() reports the connection's last row id, which a contentless FTS5 delete can leave at
      // its tombstone page's, past 2^53. Node 26 throws reading that as a number, after the write
      // is done (#1289).
      if (cache === writes) statement.setReadBigInts(true);
      if (cache === rowReads) statement.setReturnArrays(true);
      cache.set(sql, statement);
    }
    return statement;
  };
  let transactionDepth = 0;
  let rollbackCount = 0;
  let inBackground = false;
  /** A background write was refused as another program holds the database, and none was taken since. */
  let held = false;
  const waitFor = (ms: number) => db.exec(`PRAGMA busy_timeout = ${ms}`);
  const failed = (error: unknown, wasInTransaction = false): unknown => {
    if (wasInTransaction && !db.isTransaction) rollbackCount++;
    if (inBackground && !held && heldByAnotherProcess(error)) {
      held = true;
      waitFor(0);
    }
    return attachPath(error, dbFile);
  };

  return {
    exec(sql) {
      const wasInTransaction = db.isTransaction;
      try {
        db.exec(sql);
        if (/\bROLLBACK\b/i.test(sql)) rollbackCount++;
      } catch (error) {
        throw failed(error, wasInTransaction);
      }
    },
    run(sql, params: readonly SqlValue[] = []) {
      const wasInTransaction = db.isTransaction;
      try {
        prepare(sql, writes).run(...params);
        if (/\bROLLBACK\b/i.test(sql)) rollbackCount++;
        held = false;
      } catch (error) {
        throw failed(error, wasInTransaction);
      }
    },
    get<Row>(sql: string, params: readonly SqlValue[] = []) {
      const wasInTransaction = db.isTransaction;
      try {
        return prepare(sql, reads).get(...params) as Row | undefined;
      } catch (error) {
        throw failed(error, wasInTransaction);
      }
    },
    all<Row>(sql: string, params: readonly SqlValue[] = []) {
      const wasInTransaction = db.isTransaction;
      try {
        return prepare(sql, reads).all(...params) as Row[];
      } catch (error) {
        throw failed(error, wasInTransaction);
      }
    },
    eachRow(sql, params, onRow) {
      const wasInTransaction = db.isTransaction;
      try {
        for (const row of prepare(sql, rowReads).iterate(...params)) {
          if (onRow(row as unknown as readonly SqlValue[]) === false) break;
        }
      } catch (error) {
        throw failed(error, wasInTransaction);
      }
    },
    transaction(fn) {
      if (transactionDepth > 0) return fn();
      try {
        db.exec("BEGIN IMMEDIATE");
        held = false;
      } catch (error) {
        throw failed(error);
      }
      transactionDepth++;
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        rollbackCount++;
        // A full disk or an I/O error has SQLite roll back on its own; a second ROLLBACK would
        // throw and hide why the write failed.
        if (db.isTransaction) db.exec("ROLLBACK");
        throw failed(error);
      } finally {
        transactionDepth--;
      }
    },
    rollbacks() {
      return rollbackCount;
    },
    background(fn) {
      if (inBackground || transactionDepth > 0) return fn();
      inBackground = true;
      waitFor(held ? 0 : BACKGROUND_WAIT_MS);
      try {
        return fn();
      } finally {
        inBackground = false;
        if (db.isOpen) waitFor(WAIT_MS);
      }
    },
    close() {
      if (!db.isOpen) return;
      reads.clear();
      rowReads.clear();
      writes.clear();
      db.close();
    },
  };
}

function setUp(db: DatabaseSync): void {
  db.exec(WAL);
  // Freed pages otherwise keep words after a Note update is folded or deleted.
  db.exec("PRAGMA secure_delete = ON");
  // Each commit is on disk before it returns: a Task's journal must survive a force-quit (#126).
  db.exec("PRAGMA synchronous = FULL");
  // macOS leaves what it was told to sync in the disk's own cache: without this, a power cut while
  // the journal goes into the database file can damage it (#5195). Other systems ignore it.
  db.exec("PRAGMA checkpoint_fullfsync = ON");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`PRAGMA busy_timeout = ${WAIT_MS}`);
}
