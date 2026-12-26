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
import { moveLaterMeetings } from "./libraryRestoreMeetings";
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
  const unfinished = finishLibraryRestore(dataDir);
  if (unfinished) return unfinished;
  const aside = makeAsideFolder(dataDir, now);
  const temporary = join(aside, `${DATABASE_FILE}.preparing`);
  const restored = join(aside, `${DATABASE_FILE}.restored`);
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
    flushFolder(aside);
    flushFolder(dataDir);
  } finally {
    rmSync(temporary, { force: true });
  }
  finishRestore(dataDir, aside);
  return aside;
}

export function finishLibraryRestore(dataDir: string): string | null {
  let unfinished: string | null = null;
  for (const name of namesIn(dataDir).filter((item) =>
    /^Old data \d{4}-\d\d-\d\d(?: \(\d+\))?$/.test(item),
  )) {
    const aside = join(dataDir, name);
    if (!lstatSync(aside).isDirectory()) continue;
    const restored = join(aside, `${DATABASE_FILE}.restored`);
    for (const ending of ["", "-wal", "-shm", "-journal"])
      rmSync(join(aside, `${DATABASE_FILE}.preparing${ending}`), { force: true });
    if (!existsSync(restored)) continue;
    if (unfinished) throw new Error("More than one Library restore is unfinished.");
    unfinished = aside;
  }
  if (unfinished) finishRestore(dataDir, unfinished);
  return unfinished;
}

function finishRestore(dataDir: string, aside: string): void {
  for (const name of CLEARED_AT_START) {
    if (existsSync(join(dataDir, name))) keepAgain(join(dataDir, name), join(aside, name));
  }
  moveLaterMeetings(dataDir, aside, join(aside, `${DATABASE_FILE}.restored`));
  moveInto(aside, dataDir, (name) => DATABASE_FILES.has(name));
  flushFolder(aside);
  flushFolder(dataDir);
  renameSync(join(aside, `${DATABASE_FILE}.restored`), join(dataDir, DATABASE_FILE));
  flushFolder(aside);
  flushFolder(dataDir);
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
