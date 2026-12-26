/**
 * The copies of the Library's database as files, in the data folder's "Library copies". Each is
 * written under a temporary name, checked and flushed to the disk before it gets its own, so a file
 * with a copy's name is always whole. Loaded by the threads that make them, so nothing of Electron.
 */
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATABASE_FILE } from "../core/core/types";
import type { LibraryCopy, LibraryCopyOutcome } from "../core/libraryCopies";
import { databaseDamaged, migrations } from "../core/storage";
import { unsavedReason } from "../core/unsavedChanges";

export const COPIES_FOLDER = "Library copies";

const LATEST_SCHEMA = migrations.at(-1)?.version ?? 0;
const COPY_NAME = /^incarnamind-(\d{4}-\d\d-\d\d)T(\d\d)(\d\d)(\d\d)Z(-before-update)?\.db$/;
const UNFINISHED = ".part";
const ROOM_LEFT = 2 * 1024 ** 3;
/** A copy that replaces all the others gives their room back, so it needs little beyond itself. */
const ROOM_LEFT_REPLACING = 200 * 1024 ** 2;

export interface MadeCopy {
  outcome: LibraryCopyOutcome;
  /** What went wrong, for the log. */
  error?: string;
}

/** The copies in `dataDir`, newest first. */
export function libraryCopiesIn(dataDir: string): LibraryCopy[] {
  const folder = join(dataDir, COPIES_FOLDER);
  return namesIn(folder)
    .flatMap((name) => {
      const parts = COPY_NAME.exec(name);
      const size = statSync(join(folder, name), { throwIfNoEntry: false })?.size;
      if (!parts || size === undefined) return [];
      const [, day, hour, minute, second, update] = parts;
      return {
        id: name,
        madeAt: `${day}T${hour}:${minute}:${second}.000Z`,
        bytes: size,
        beforeUpdate: update !== undefined,
      };
    })
    .sort((a, b) => b.madeAt.localeCompare(a.madeAt));
}

export const libraryCopyPath = (dataDir: string, copy: Pick<LibraryCopy, "id">): string =>
  join(dataDir, COPIES_FOLDER, copy.id);

export function removeLibraryCopies(dataDir: string, ids: readonly string[]): void {
  for (const id of ids) rmSync(libraryCopyPath(dataDir, { id }), { force: true });
}

/** Copies the database in `dataDir`, which may be in use meanwhile. */
export function makeLibraryCopy(
  dataDir: string,
  options: { beforeUpdate?: boolean; replacing?: boolean; now?: Date } = {},
): MadeCopy {
  const { beforeUpdate = false, replacing = false, now = new Date() } = options;
  const file = join(dataDir, DATABASE_FILE);
  const folder = join(dataDir, COPIES_FOLDER);
  const second = now.toISOString().slice(0, 19).replaceAll(":", "");
  const name = `incarnamind-${second}Z${beforeUpdate ? "-before-update" : ""}.db`;
  const unfinished = join(folder, `${name}${UNFINISHED}`);
  let db: DatabaseSync | undefined;
  try {
    mkdirSync(folder, { recursive: true, mode: statSync(dataDir).mode & 0o777 });
    for (const left of namesIn(folder)) {
      if (left.endsWith(UNFINISHED)) rmSync(join(folder, left), { force: true });
    }
    db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    const { bavail, bsize } = statfsSync(folder);
    if (bavail * bsize - sizeOf(db) < (replacing ? ROOM_LEFT_REPLACING : ROOM_LEFT)) {
      return { outcome: "no-room" };
    }
    db.prepare("VACUUM INTO ?").run(unfinished);
    const fault = faultIn(unfinished);
    if (fault !== null) return { outcome: "failed", error: fault };
    chmodSync(unfinished, statSync(file).mode & 0o777);
    flush(unfinished);
    renameSync(unfinished, join(folder, name));
    flushFolder(folder);
    return { outcome: "made" };
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    if (databaseDamaged(error)) return { outcome: "damaged", error: words };
    return { outcome: unsavedReason(error) === "full" ? "no-room" : "failed", error: words };
  } finally {
    db?.close();
    rmSync(unfinished, { force: true });
  }
}

/** What SQLite finds wrong in the database at `file`; null for one that is whole. */
export function faultIn(file: string): string | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const found = db.prepare("PRAGMA quick_check(1)").get()?.quick_check;
    if (found !== "ok") return String(found);
    return Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0) > 0
      ? null
      : "The copy has no Library schema.";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    db?.close();
  }
}

/**
 * The newest copy this version can open whole, or null. One a newer version made is no use to it.
 */
export function newestGoodCopy(dataDir: string): LibraryCopy | null {
  return (
    libraryCopiesIn(dataDir).find((copy) => {
      const file = libraryCopyPath(dataDir, copy);
      return faultIn(file) === null && schemaVersionOf(file) <= LATEST_SCHEMA;
    }) ?? null
  );
}

function schemaVersionOf(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
  } finally {
    db.close();
  }
}

/** Has what was written to `file` on the disk before the caller goes on. */
export function flush(file: string): void {
  // Windows flushes only a file opened for writing.
  const handle = openSync(file, "r+");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

/** Has a rename in `folder` on the disk too, where the system can. */
export function flushFolder(folder: string): void {
  if (process.platform === "win32") return;
  const handle = openSync(folder, "r");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

function sizeOf(db: DatabaseSync): number {
  const read = (name: string) => Number(db.prepare(`PRAGMA ${name}`).get()?.[name] ?? 0);
  return (read("page_count") - read("freelist_count")) * read("page_size");
}

export function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** When the database in `dataDir` was last written, by itself or its log. */
export function databaseChangedAt(dataDir: string): string {
  const times = ["", "-wal"].map(
    (ending) =>
      statSync(join(dataDir, `${DATABASE_FILE}${ending}`), { throwIfNoEntry: false })?.mtimeMs ?? 0,
  );
  return new Date(Math.max(...times)).toISOString();
}
