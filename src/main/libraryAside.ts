import { mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { DATABASE_FILE } from "../core/core/types";
import { isRecord } from "../core/errors";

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

const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/** What is wrong with the User's Library when a start failed with `error`; null for any other failure. */
export function libraryLoss(error: unknown): LibraryLoss | null {
  if (error instanceof LibraryGoneError) return error.loss;
  const code = isRecord(error) && typeof error.errcode === "number" ? error.errcode & 0xff : null;
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB ? "damaged" : null;
}

/**
 * Moves the Library's files into a new folder of the data folder, so the next start begins empty,
 * and returns that folder. Every file moves or none does.
 */
export function moveLibraryAside(dataDir: string, now = new Date()): string {
  const names = namesIn(dataDir);
  const aside = join(dataDir, freeName(names, `Old data ${now.toISOString().slice(0, 10)}`));
  mkdirSync(aside);
  const moved: string[] = [];
  try {
    for (const name of names) {
      if (!LIBRARY_ENTRIES.has(name) && !DATABASE_FILES.has(name)) continue;
      renameSync(join(dataDir, name), join(aside, name));
      moved.push(name);
    }
  } catch (error) {
    for (const name of moved) renameSync(join(aside, name), join(dataDir, name));
    throw error;
  }
  return aside;
}

function namesIn(dataDir: string): string[] {
  try {
    return readdirSync(dataDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function freeName(taken: readonly string[], name: string): string {
  let free = name;
  for (let n = 2; taken.includes(free); n += 1) free = `${name} (${n})`;
  return free;
}
