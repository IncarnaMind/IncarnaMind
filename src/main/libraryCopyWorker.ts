/** Makes a copy of the Library's database, or looks for the newest good one, off the main thread. */
import { parentPort, workerData } from "node:worker_threads";
import type { LibraryCopy } from "../core/libraryCopies";
import { type MadeCopy, makeLibraryCopy, newestGoodCopy } from "./libraryCopyFiles";

export type LibraryCopyJob =
  | { kind: "make"; dataDir: string; replacing: boolean }
  | { kind: "newest-good"; dataDir: string };
export type LibraryCopyResult = MadeCopy | LibraryCopy | null;

const port = parentPort;
if (!port) throw new Error("The Library copy worker must run as a worker thread.");
const job = workerData as LibraryCopyJob;
const result: LibraryCopyResult =
  job.kind === "make"
    ? makeLibraryCopy(job.dataDir, { replacing: job.replacing })
    : newestGoodCopy(job.dataDir);
port.postMessage(result);
