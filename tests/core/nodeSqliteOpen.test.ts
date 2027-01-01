import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openDatabase } from "../../src/core/storage";
import { openNodeSqlite } from "../../src/core/storage/node-sqlite";

const sqlite = vi.hoisted(() => ({
  open: vi.fn<(file: string) => void>(),
  exec: vi.fn<(sql: string) => void>(),
  close: vi.fn<() => void>(),
  get: vi.fn<(...params: unknown[]) => unknown>(),
  all: vi.fn<(...params: unknown[]) => unknown[]>(),
  run: vi.fn<(...params: unknown[]) => void>(),
  bigInts: vi.fn<(enabled: boolean) => void>(),
}));

vi.mock("node:sqlite", () => ({
  DatabaseSync: class {
    isOpen = true;
    constructor(file: string) {
      sqlite.open(file);
    }
    exec(sql: string) {
      sqlite.exec(sql);
    }
    prepare() {
      return {
        setReadBigInts: sqlite.bigInts,
        get: sqlite.get,
        all: sqlite.all,
        run: sqlite.run,
      };
    }
    close() {
      this.isOpen = false;
      sqlite.close();
    }
  },
}));

const WAL = "PRAGMA journal_mode = WAL";
const pragmas = [
  WAL,
  "PRAGMA secure_delete = ON",
  "PRAGMA synchronous = FULL",
  "PRAGMA checkpoint_fullfsync = ON",
  "PRAGMA foreign_keys = ON",
  "PRAGMA busy_timeout = 5000",
];
const platform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { configurable: true, value });
}

function sqliteError(errcode: number) {
  return Object.assign(new Error(`SQLite error ${errcode}`), { code: "ERR_SQLITE_ERROR", errcode });
}

function thrownBy(open: () => unknown): unknown {
  try {
    open();
  } catch (error) {
    return error;
  }
  throw new Error("The database operation unexpectedly succeeded.");
}

beforeEach(() => {
  vi.resetAllMocks();
  setPlatform("win32");
  sqlite.all.mockReturnValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  if (!platform) throw new Error("The test could not restore the native platform.");
  Object.defineProperty(process, "platform", platform);
});

test("the storage entry returns an adapter with the existing ordered startup pragmas", () => {
  expect(openDatabase).toBe(openNodeSqlite);
  const db = openDatabase("saved.db");
  expect(sqlite.open).toHaveBeenCalledExactlyOnceWith("saved.db");
  expect(sqlite.exec.mock.calls.map(([sql]) => sql)).toEqual(pragmas);
  sqlite.get.mockReturnValue({ title: "Saved" });
  expect(db.get("SELECT title FROM minds WHERE id = ?", ["mind-1"])).toEqual({ title: "Saved" });
  db.run("UPDATE minds SET title = ?", ["Kept"]);
  expect(sqlite.run).toHaveBeenCalledExactlyOnceWith("Kept");
  expect(sqlite.bigInts).toHaveBeenCalledExactlyOnceWith(true);
  db.close();
  db.close();
  expect(sqlite.close).toHaveBeenCalledTimes(1);
});

test.each([
  ["win32", 1546],
  ["darwin", 1546],
  ["linux", 1546],
  ["win32", 5],
  ["win32", 10],
  ["win32", 266],
  ["win32", 522],
] as const)("does not retry first WAL error %s on %s and closes the handle", (host, code) => {
  setPlatform(host);
  const error = sqliteError(code);
  sqlite.exec.mockImplementation(() => {
    throw error;
  });
  expect(thrownBy(() => openDatabase("saved.db"))).toBe(error);
  expect(sqlite.exec).toHaveBeenCalledExactlyOnceWith(WAL);
  expect(sqlite.close).toHaveBeenCalledTimes(1);
});

test("a database constructor failure throws without running pragmas", () => {
  const error = sqliteError(1546);
  sqlite.open.mockImplementation(() => {
    throw error;
  });
  expect(thrownBy(() => openDatabase("saved.db"))).toBe(error);
  expect(sqlite.open).toHaveBeenCalledTimes(1);
  expect(sqlite.exec).not.toHaveBeenCalled();
  expect(sqlite.close).not.toHaveBeenCalled();
});

test.each([
  ["a WAL error", (sql: string) => sql === WAL, sqliteError(26)],
  ["a WAL truncate error", (sql: string) => sql === WAL, sqliteError(1546)],
  ["a later pragma", (sql: string) => sql === "PRAGMA foreign_keys = ON", sqliteError(1)],
])("a setup that fails on %s closes its connection before it throws", (_case, fails, error) => {
  sqlite.exec.mockImplementation((sql) => {
    if (fails(sql)) throw error;
  });
  expect(thrownBy(() => openDatabase("saved.db"))).toBe(error);
  expect(sqlite.close).toHaveBeenCalledTimes(1);
});
