/**
 * Opens the content database on its own connection and applies its pending migrations, off the
 * main thread, while the first window loads (#2104), after a copy of the database as the earlier
 * version left it. The connection is closed before the thread ends, so the core opens a migrated
 * file that nothing else holds.
 */
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { isRecord } from "../core/errors";
import { migrate, migrations, openDatabase } from "../core/storage";
import {
  libraryCopiesIn,
  type MadeCopy,
  makeLibraryCopy,
  removeLibraryCopies,
} from "./libraryCopyFiles";

export type MigrationMessage =
  | { kind: "applied"; version: number }
  | { kind: "copying" }
  | { kind: "copied"; made: MadeCopy; elapsedMs: number };

const port = parentPort;
if (!port) throw new Error("The migration worker must run as a worker thread.");
if (!isRecord(workerData) || typeof workerData.file !== "string" || !isAbsolute(workerData.file))
  throw new Error("The migration worker needs the database file's absolute path as `file`.");
const file = workerData.file;
const send = (message: MigrationMessage) => port.postMessage(message);

mkdirSync(dirname(file), { recursive: true });
const db = openDatabase(file);
try {
  if (madeByEarlierVersion()) copyFirst();
  migrate(db, undefined, (version) => send({ kind: "applied", version }));
} finally {
  db.close();
}

function madeByEarlierVersion(): boolean {
  const version = db.get<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0;
  return version > 0 && version < (migrations.at(-1)?.version ?? 0);
}

/** The update goes on without a copy where none can be made, as on a full disk; the log says so. */
function copyFirst(): void {
  const dataDir = dirname(file);
  send({ kind: "copying" });
  const started = performance.now();
  const made = makeLibraryCopy(dataDir, { beforeUpdate: true });
  if (made.outcome === "made") {
    const [, ...earlier] = libraryCopiesIn(dataDir).filter((copy) => copy.beforeUpdate);
    removeLibraryCopies(
      dataDir,
      earlier.map((copy) => copy.id),
    );
  }
  send({ kind: "copied", made, elapsedMs: Math.round(performance.now() - started) });
}
