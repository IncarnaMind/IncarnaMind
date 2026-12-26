import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { disconnectWithoutKeys } from "../core/agents/keptKeys";
import { DATABASE_FILE } from "../core/core/types";
import type { LibraryCopy } from "../core/libraryCopies";
import { databaseDamaged, openDatabase } from "../core/storage";
import { COPIES_FOLDER, flush, flushFolder, libraryCopyPath, namesIn } from "./libraryCopyFiles";
import { renewRestoreDates } from "./libraryRestoreDates";
import { completeInstalled, installedCopy, installRestored } from "./libraryRestoreInstall";
import { moveLaterMeetings, putLaterMeetingsBack } from "./libraryRestoreMeetings";
import { secretNamesIn } from "./secretsFile";

/**
 * What the core keeps in the data folder beside its database, and clears by the database's rows:
 * started on an empty one, it would delete files whose rows are only missing. `skills` is made on
 * every start, so any data folder used before holds one of these. Written out rather than imported,
 * as the window waits for this file and the modules that name them are large.
 */
export const LIBRARY_ENTRIES: ReadonlySet<string> = new Set([
  "Canvases",
  "Cited page slices",
  "Cited pages",
  "Example contracts",
  "Example meeting",
  "Example papers",
  "Example reports",
  "Examples",
  "Handed files",
  "Kept decks",
  COPIES_FOLDER,
  "Notes",
  "Own AI conversations",
  "Saved text",
  "Sources",
  "Transcripts",
  "Web pages",
  "Word imports",
  "conversation-files-dirs.json",
  "converted",
  "deck-proposal-undos",
  "documents",
  "meetings",
  "request-traces",
  "secrets.json",
  "skills",
  "示例会议",
  "示例合同",
  "示例报告",
  "示例文档",
  "示例论文",
]);

const DATABASE_FILES: ReadonlySet<string> = new Set(
  ["", "-wal", "-shm", "-journal"].map((ending) => `${DATABASE_FILE}${ending}`),
);

export type LibraryLoss = "missing" | "empty" | "damaged";

/** The database isn't there, or holds nothing, in a data folder that was used before. */
export class LibraryGoneError extends Error {
  constructor(readonly loss: "missing" | "empty") {
    super(`${DATABASE_FILE} is ${loss} in a data folder that was used before.`);
    this.name = "LibraryGoneError";
  }
}

/** A started restore still needs to finish before the Library can be opened. */
export class RestorePendingError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "RestorePendingError";
  }
}

/** Throws `LibraryGoneError` before SQLite can make a new database where the User's was. */
export function assertLibraryThere(dataDir: string): void {
  const size = statSync(join(dataDir, DATABASE_FILE), { throwIfNoEntry: false })?.size;
  if (size) return;
  if (!namesIn(dataDir).some((name) => LIBRARY_ENTRIES.has(name))) return;
  throw new LibraryGoneError(size === undefined ? "missing" : "empty");
}

/** What is wrong with the User's Library when a start failed with `error`; null for any other failure. */
export function libraryLoss(error: unknown): LibraryLoss | null {
  if (error instanceof LibraryGoneError) return error.loss;
  return databaseDamaged(error) ? "damaged" : null;
}

/**
 * Moves the Library's files into a new folder of the data folder, so the next start begins empty,
 * and returns that folder. Every file moves or none does.
 */
export function moveLibraryAside(dataDir: string, now = new Date()): string {
  cancelLibraryRestore(dataDir);
  const aside = makeAsideFolder(dataDir, now);
  moveInto(aside, dataDir, (name) => LIBRARY_ENTRIES.has(name) || DATABASE_FILES.has(name));
  return aside;
}

/**
 * Puts `copy` in the place of the Library's database, which moves into a new folder of the data
 * folder, returned, with whatever is there of it. The copy itself stays where it is, and an AI
 * disconnected since it was made stays disconnected. The next start deletes files whose rows the
 * copy doesn't have, so that folder keeps those as well.
 */
export function restoreLibraryCopy(
  dataDir: string,
  copy: Pick<LibraryCopy, "id">,
  now = new Date(),
): string {
  const pending = unfinishedRestore(dataDir);
  if (pending) {
    const hadDatabase = hasOldDatabase(dataDir, pending);
    try {
      finishRestore(dataDir, pending);
    } catch (error) {
      withdrawAfterFailure(dataDir, pending, hadDatabase, error);
      throw error;
    }
    return pending;
  }
  const aside = makeAsideFolder(dataDir, now);
  const temporary = join(aside, `${DATABASE_FILE}.preparing`);
  const restored = join(aside, `${DATABASE_FILE}.restored`);
  const hadDatabase = existsSync(join(dataDir, DATABASE_FILE));
  let prepared = false;
  try {
    try {
      copyFileSync(libraryCopyPath(dataDir, copy), temporary);
      const db = openDatabase(temporary);
      try {
        disconnectWithoutKeys(db, secretNamesIn(dataDir), now.toISOString());
        renewRestoreDates(db, join(dataDir, DATABASE_FILE), now);
      } finally {
        db.close();
      }
      flush(temporary);
      renameSync(temporary, restored);
      prepared = true;
    } finally {
      rmSync(temporary, { force: true });
    }
    flushFolder(aside);
    flushFolder(dataDir);
    finishRestore(dataDir, aside);
  } catch (error) {
    if (prepared) withdrawAfterFailure(dataDir, aside, hadDatabase, error);
    throw error;
  }
  return aside;
}

export function finishLibraryRestore(dataDir: string): string | null {
  const aside = unfinishedRestore(dataDir);
  if (aside) finishRestore(dataDir, aside);
  return aside;
}

export function cancelLibraryRestore(dataDir: string): void {
  try {
    const aside = unfinishedRestore(dataDir);
    if (aside) withdrawRestore(dataDir, aside, hasOldDatabase(dataDir, aside));
  } catch (error) {
    throw new RestorePendingError(error);
  }
}

function unfinishedRestore(dataDir: string): string | null {
  const found: string[] = [];
  for (const name of namesIn(dataDir)
    .filter((item) => /^Old data \d{4}-\d\d-\d\d(?: \(\d+\))?$/.test(item))
    .sort()) {
    const aside = join(dataDir, name);
    if (!lstatSync(aside).isDirectory()) continue;
    for (const ending of ["", "-wal", "-shm", "-journal"])
      rmSync(join(aside, `${DATABASE_FILE}.preparing${ending}`), { force: true });
    if (existsSync(join(aside, `${DATABASE_FILE}.restored`))) found.push(aside);
  }
  const chosen = found.find((aside) => existsSync(join(aside, DATABASE_FILE))) ?? found[0];
  if (!chosen) return null;
  for (const aside of found) {
    if (aside === chosen) continue;
    const name = freeName(namesIn(aside), `${DATABASE_FILE}.restore-unused`);
    renameSync(join(aside, `${DATABASE_FILE}.restored`), join(aside, name));
    flushFolder(aside);
  }
  return chosen;
}

function hasOldDatabase(dataDir: string, aside: string): boolean {
  return existsSync(join(aside, DATABASE_FILE)) || existsSync(join(dataDir, DATABASE_FILE));
}

function withdrawAfterFailure(
  dataDir: string,
  aside: string,
  hadDatabase: boolean,
  failure: unknown,
): void {
  try {
    withdrawRestore(dataDir, aside, hadDatabase);
  } catch (error) {
    const first = failure instanceof Error ? failure.message : String(failure);
    const second = error instanceof Error ? error.message : String(error);
    throw new RestorePendingError(new AggregateError([failure, error], `${first}; ${second}`));
  }
}

function withdrawRestore(dataDir: string, aside: string, hadDatabase: boolean): void {
  const restored = join(aside, `${DATABASE_FILE}.restored`);
  const database = join(dataDir, DATABASE_FILE);
  if (!existsSync(restored) && existsSync(database)) renameSync(database, restored);
  if (installedCopy(dataDir, aside, !hadDatabase)) rmSync(database);
  putLaterMeetingsBack(dataDir, aside, restored);
  for (const name of DATABASE_FILES) {
    const from = join(aside, name);
    if (!existsSync(from)) continue;
    const to = join(dataDir, name);
    if (existsSync(to)) throw new Error(`The Library already has ${name}.`);
    renameSync(from, to);
  }
  if (hadDatabase && !existsSync(database)) throw new Error("The original Library is missing.");
  rmSync(`${database}.installing`, { force: true });
  flushFolder(aside);
  flushFolder(dataDir);
  rmSync(restored, { force: true });
  flushFolder(aside);
}

function finishRestore(dataDir: string, aside: string): void {
  if (installedCopy(dataDir, aside)) {
    completeInstalled(dataDir, aside);
    return;
  }
  for (const name of CLEARED_AT_START) {
    if (existsSync(join(dataDir, name))) keepAgain(join(dataDir, name), join(aside, name));
  }
  moveInto(aside, dataDir, (name) => DATABASE_FILES.has(name));
  moveLaterMeetings(dataDir, aside, join(aside, `${DATABASE_FILE}.restored`));
  flushFolder(aside);
  flushFolder(dataDir);
  installRestored(dataDir, aside);
}

/** The folders whose files the core deletes at a start that finds no row for them. */
const CLEARED_AT_START = [
  "Kept decks",
  "Word imports",
  "Cited pages",
  "Cited page slices",
  "Web pages/pictures",
  "Web pages/looks",
  "skills",
];

/** Gives every file in `from` a second name in `to`, or copies it where the disk can't. */
function keepAgain(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (entry.isDirectory()) keepAgain(source, target);
    else if (entry.isFile() && !existsSync(target)) {
      try {
        linkSync(source, target);
      } catch {
        const partial = `${target}.restore-part`;
        rmSync(partial, { force: true });
        try {
          copyFileSync(source, partial);
          flush(partial);
          renameSync(partial, target);
        } finally {
          rmSync(partial, { force: true });
        }
      }
    }
  }
  flushFolder(to);
}

function makeAsideFolder(dataDir: string, now: Date): string {
  const name = freeName(namesIn(dataDir), `Old data ${now.toISOString().slice(0, 10)}`);
  mkdirSync(join(dataDir, name));
  return join(dataDir, name);
}

/** Moves what `chosen` names in `dataDir` into `aside`: all of it, or nothing. */
function moveInto(aside: string, dataDir: string, chosen: (name: string) => boolean): void {
  const moved: string[] = [];
  try {
    for (const name of namesIn(dataDir).filter(chosen)) {
      if (existsSync(join(aside, name))) throw new Error(`The old Library already has ${name}.`);
      renameSync(join(dataDir, name), join(aside, name));
      moved.push(name);
    }
  } catch (error) {
    const stuck: unknown[] = [];
    for (const name of moved) {
      try {
        renameSync(join(aside, name), join(dataDir, name));
      } catch (backError) {
        stuck.push(backError);
      }
    }
    throw stuck.length > 0 ? new AggregateError([error, ...stuck], String(error)) : error;
  }
}

function freeName(taken: readonly string[], name: string): string {
  let free = name;
  for (let n = 2; taken.includes(free); n += 1) free = `${name} (${n})`;
  return free;
}
