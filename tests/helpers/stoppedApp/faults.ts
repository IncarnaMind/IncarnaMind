/**
 * Every write a process makes, counted in one place, so a test can end the process at one of them
 * or have it fail (#5195): the statements that change a database, and the calls that change files.
 * Reads of files are counted and refused by `busyFiles.mjs`, in every thread.
 */
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { getEnvironmentData } from "node:worker_threads";

export type Fault =
  /** The process ends at once, as with a power switch, before, halfway through or after its write. */
  | { kind: "stop"; at: number; when: "before" | "half" | "after" }
  | { kind: "stopAt"; contains: string; when: "before" | "after" }
  | { kind: "fullAt"; contains: string }
  | { kind: "heldAt"; contains: string; writes: number }
  /** The disk is full for `writes` writes from this one. */
  | { kind: "full"; at: number; writes: number }
  /** Another program holds the file for `writes` writes from this one. */
  | { kind: "held"; at: number; writes: number }
  /** Another program holds the files for `reads` reads of files from this one. */
  | { kind: "busy"; at: number; reads: number };

type Call = (this: unknown, ...args: never[]) => unknown;

/** Above 0 inside a write, as some of Node's calls make others, and in what isn't the app's own. */
let apart = 0;
const uncounted =
  <A extends unknown[], R>(call: (...args: A) => R) =>
  (...args: A): R => {
    apart += 1;
    try {
      return call(...args);
    } finally {
      apart -= 1;
    }
  };

/** For this process's own notes and for what the User does to their files. */
export const untouched = {
  writeFileSync: uncounted(fs.writeFileSync),
  mkdirSync: uncounted(fs.mkdirSync),
  rmSync: uncounted(fs.rmSync),
  renameSync: uncounted(fs.renameSync),
};

let writes = 0;
let fault: Fault | null = null;
let hit: string | null = null;
let told: (what: string) => void = () => undefined;

/** As `busyFiles.mjs` shares them: the reads so far, the first refused, the first not, the one met. */
const reads = () => getEnvironmentData("incarnamind-test-reads") as unknown as Int32Array;
const LAST = 2 ** 31 - 1;

export const writesSoFar = () => writes;
export const readsSoFar = () => Atomics.load(reads(), 0);
/** Leaves out the reads a test made itself, since there were `before`. */
export const forgetReads = (before: number) => Atomics.store(reads(), 0, before);

/** What the fault met, once it has. */
export function faultMet(): string | null {
  if (hit === null && fault?.kind === "busy" && Atomics.load(reads(), 3) > 0) {
    hit = `read ${Atomics.load(reads(), 3)}`;
    told(hit);
  }
  return hit;
}

/** Counts from 1 from now on, and does `next` when its write comes. */
export function armFault(next: Fault | null, tell: (what: string) => void): void {
  writes = 0;
  hit = null;
  fault = next;
  told = tell;
  Atomics.store(reads(), 0, 0);
  Atomics.store(reads(), 3, 0);
  const busy = next?.kind === "busy" ? next : { at: LAST, reads: 0 };
  Atomics.store(reads(), 1, busy.at);
  Atomics.store(reads(), 2, Math.min(LAST, busy.at + busy.reads));
}

/** The disk has space again, and nothing holds a file. */
export function liftFault(): void {
  faultMet();
  fault = null;
  Atomics.store(reads(), 1, LAST);
}

function stop(): never {
  process.kill(process.pid, "SIGKILL");
  // The signal ends the process here; nothing after it may run meanwhile.
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
}

interface Write {
  /** What it is, for the case's report. */
  what: string;
  /** Does half of it, where half of it can be done. */
  half?: () => unknown;
  /** Its failure on a full disk, or for a held file; null: it doesn't fail so. */
  fails: (kind: "full" | "held") => Error | null;
}

/** Runs one write, with the fault when it is this one's turn. Settles for a promise too. */
function write<T>(described: Write, does: () => T): T {
  if (apart > 0) return does();
  const run = uncounted(does);
  const at = ++writes;
  if (fault?.kind === "stopAt") {
    if (!described.what.includes(fault.contains)) return run();
    hit = described.what;
    told(described.what);
    if (fault.when === "before") stop();
    const done = run();
    if (done instanceof Promise) return done.then(stop, stop) as T;
    stop();
  }
  if (fault?.kind === "fullAt") {
    if (!described.what.includes(fault.contains)) return run();
    const failure = described.fails("full");
    if (!failure) return run();
    fault = null;
    hit = described.what;
    told(described.what);
    throw failure;
  }
  if (fault?.kind === "heldAt") {
    if (!described.what.includes(fault.contains)) return run();
    if (!described.fails("held")) return run();
    fault = { kind: "held", at, writes: fault.writes };
  }
  if (!fault || fault.kind === "busy" || at < fault.at) return run();
  if (fault.kind === "stop") {
    if (at !== fault.at) return run();
    hit = described.what;
    told(described.what);
    if (fault.when === "before") stop();
    if (fault.when === "half" && described.half) {
      const done = uncounted(described.half)();
      if (done instanceof Promise) return done.then(stop, stop) as T;
      stop();
    }
    const done = run();
    if (done instanceof Promise) return done.then(stop, stop) as T;
    stop();
  }
  if (at >= fault.at + fault.writes) return run();
  const failure = described.fails(fault.kind);
  if (!failure) return run();
  if (hit === null) {
    hit = described.what;
    told(described.what);
  }
  throw failure;
}

const CODES = {
  full: {
    file: ["ENOSPC", -28, "no space left on device"],
    sqlite: [13, "database or disk is full"],
  },
  held: { file: ["EBUSY", -16, "resource busy or locked"], sqlite: [5, "database is locked"] },
} as const;

const fileFailure = (kind: "full" | "held", call: string, path: string) => {
  const [code, errno, words] = CODES[kind].file;
  return Object.assign(new Error(`${code}: ${words}, ${call} '${path}'`), {
    code,
    errno,
    syscall: call,
    path,
  });
};

const sqliteFailure = (kind: "full" | "held") => {
  const [errcode, errstr] = CODES[kind].sqlite;
  return Object.assign(new Error(errstr), { code: "ERR_SQLITE_ERROR", errcode, errstr });
};

const CHANGES =
  /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|WITH[\s\S]*?\b(?:INSERT|UPDATE|DELETE)\b|COMMIT|VACUUM|END)\b/i;

const shortSql = (sql: string) => sql.replace(/\s+/g, " ").trim().slice(0, 90);

/** A full disk or a failing one has SQLite roll the transaction back by itself, a held file not. */
function rollBack(db: DatabaseSync, exec: (sql: string) => void): void {
  if (db.isTransaction) exec("ROLLBACK");
}

function patchDatabase(): void {
  const database = DatabaseSync.prototype;
  const statement = StatementSync.prototype;
  const { exec, prepare } = database;
  const { run, get, all } = statement;
  const owner = new WeakMap<StatementSync, DatabaseSync>();
  const failing = (db: DatabaseSync | undefined) => (kind: "full" | "held") => {
    if (kind === "full" && db) rollBack(db, (sql) => exec.call(db, sql));
    return sqliteFailure(kind);
  };
  database.prepare = function (this: DatabaseSync, ...args: Parameters<typeof prepare>) {
    const made = prepare.apply(this, args);
    owner.set(made, this);
    return made;
  };
  database.exec = function (this: DatabaseSync, sql: string) {
    if (!CHANGES.test(sql)) return exec.call(this, sql);
    return write({ what: `sql ${shortSql(sql)}`, fails: failing(this) }, () =>
      exec.call(this, sql),
    );
  };
  const counted = <A extends unknown[], R>(call: (this: StatementSync, ...args: A) => R) =>
    function (this: StatementSync, ...args: A): R {
      if (!CHANGES.test(this.sourceSQL)) return call.apply(this, args);
      return write(
        { what: `sql ${shortSql(this.sourceSQL)}`, fails: failing(owner.get(this)) },
        () => call.apply(this, args),
      );
    };
  statement.run = counted(run as never) as typeof run;
  statement.get = counted(get as never) as typeof get;
  statement.all = counted(all as never) as typeof all;
}

/** A file's name with its random parts taken out, so the same write reads the same in every run. */
export const shortPath = (path: unknown) =>
  String(path)
    .split(/[\\/]/)
    .slice(-2)
    .join("/")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>")
    .replace(/[0-9a-f]{40,}/g, "<hash>");

const halfOf = (data: unknown): unknown => {
  if (typeof data === "string") return data.slice(0, Math.floor(data.length / 2));
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, Math.floor(data.byteLength / 2));
  }
  return null;
};

/** The calls that need no room on the disk, so a full one lets them through. */
const NEEDS_NO_ROOM = new Set(["rename", "rm", "unlink", "truncate", "ftruncate", "rmdir"]);

function patchFiles(within: string): void {
  const inside = (path: unknown) => typeof path === "string" && path.startsWith(within);
  const writable = (flags: unknown) => typeof flags === "string" && /[wa+]/.test(flags);
  const descriptors = new Map<number, string>();

  const wrap = (
    target: object,
    name: string,
    call: string,
    pathOf: (self: unknown, args: readonly unknown[]) => string | null,
    dataAt: number | null,
  ) => {
    const original = Reflect.get(target, name) as Call;
    Reflect.set(target, name, function (this: unknown, ...args: unknown[]) {
      const run = (given: unknown[]) => original.apply(this, given as never[]);
      const path = pathOf(this, args);
      if (path === null) return run(args);
      const half = dataAt === null ? null : halfOf(args[dataAt]);
      const asPromise = target !== fs;
      const attempt = () =>
        write(
          {
            what: `file ${call} ${shortPath(path)}`,
            ...(half !== null &&
              dataAt !== null && {
                half: () => run([...args.slice(0, dataAt), half, ...args.slice(dataAt + 1)]),
              }),
            fails: (kind) =>
              kind === "full" && NEEDS_NO_ROOM.has(call) ? null : fileFailure(kind, call, path),
          },
          () => run(args),
        );
      if (!asPromise) return attempt();
      try {
        return attempt();
      } catch (error) {
        return Promise.reject(error);
      }
    });
  };

  const byPath = (at: number) => (_self: unknown, args: readonly unknown[]) =>
    inside(args[at]) ? String(args[at]) : null;
  const opened = (_self: unknown, args: readonly unknown[]) =>
    inside(args[0]) && writable(args[1]) ? String(args[0]) : null;

  const handles = new WeakMap<object, string>();
  const openHandle = fsPromises.open;
  const byHandle = (self: unknown) => handles.get(self as object) ?? null;
  let handlePatched = false;
  Reflect.set(fsPromises, "open", async (...args: Parameters<typeof openHandle>) => {
    const handle = await openHandle(...args);
    if (inside(args[0])) handles.set(handle, String(args[0]));
    if (!handlePatched) {
      handlePatched = true;
      const prototype = Object.getPrototypeOf(handle) as object;
      wrap(prototype, "writeFile", "write", byHandle, 0);
      wrap(prototype, "appendFile", "write", byHandle, 0);
      wrap(prototype, "write", "write", byHandle, 0);
      wrap(prototype, "truncate", "truncate", byHandle, null);
    }
    return handle;
  });
  wrap(fsPromises, "open", "open", opened, null);

  for (const [name, call, at, data] of [
    ["writeFile", "write", 0, 1],
    ["appendFile", "write", 0, 1],
    ["rename", "rename", 1, null],
    ["rm", "rm", 0, null],
    ["unlink", "unlink", 0, null],
    ["copyFile", "copy", 1, null],
    ["link", "link", 1, null],
    ["mkdir", "mkdir", 0, null],
    ["cp", "copy", 1, null],
  ] as const) {
    wrap(fsPromises, name, call, byPath(at), data);
    if (name !== "writeFile" && name !== "appendFile") {
      wrap(fs, `${name}Sync`, call, byPath(at), data);
    }
  }
  const openSync = fs.openSync;
  Reflect.set(fs, "openSync", (...args: Parameters<typeof openSync>) => {
    const descriptor = openSync(...args);
    if (inside(args[0])) descriptors.set(descriptor, String(args[0]));
    else descriptors.delete(descriptor);
    return descriptor;
  });
  wrap(fs, "openSync", "open", opened, null);
  const byDescriptor = (_self: unknown, args: readonly unknown[]) => {
    const [file] = args;
    if (typeof file === "number") return descriptors.get(file) ?? null;
    return inside(file) ? String(file) : null;
  };
  wrap(fs, "writeFileSync", "write", byDescriptor, 1);
  wrap(fs, "appendFileSync", "write", byDescriptor, 1);
  wrap(fs, "writeSync", "write", byDescriptor, null);
  wrap(fs, "ftruncateSync", "ftruncate", byDescriptor, null);
}

/** Counts this process's writes from now on: every database's, and those to files in `folder`. */
export function countWrites(folder: string): void {
  patchDatabase();
  patchFiles(join(folder));
  syncBuiltinESMExports();
}
