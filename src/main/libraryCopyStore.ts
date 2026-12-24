import type { Logger } from "../core/adapters";
import type { LibraryCopiesAdapter, LibraryCopy } from "../core/libraryCopies";
import {
  databaseChangedAt,
  libraryCopiesIn,
  type MadeCopy,
  removeLibraryCopies,
} from "./libraryCopyFiles";
import type { LibraryCopyJob } from "./libraryCopyWorker";
import startCopyWorker from "./libraryCopyWorker?nodeWorker";

/** Keeps copies of the database in `dataDir` for the core; `paused` for a damaged one opened anyway. */
export function createLibraryCopiesAdapter(
  dataDir: string,
  log: Logger,
  options: { paused?: boolean; quietMs?: number } = {},
): LibraryCopiesAdapter {
  return {
    ...options,
    store: {
      list: async () => libraryCopiesIn(dataDir),
      async make({ replacing }) {
        const started = performance.now();
        const made = (await run({ kind: "make", dataDir, replacing })) as MadeCopy;
        const elapsedMs = Math.round(performance.now() - started);
        if (made.outcome === "made") log.info("libraryCopy.made", { replacing, elapsedMs });
        else {
          log.warn("libraryCopy.notMade", {
            outcome: made.outcome,
            ...(made.error !== undefined && { error: made.error }),
          });
        }
        return made.outcome;
      },
      remove: async (ids) => removeLibraryCopies(dataDir, ids),
      newestGood: async () =>
        (await run({ kind: "newest-good", dataDir })) as LibraryCopy | null,
      changedAt: async () => databaseChangedAt(dataDir),
    },
  };
}

function run(job: LibraryCopyJob): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = startCopyWorker({ name: "incarnamind-library-copy", workerData: job });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) =>
      reject(new Error(`The Library copy worker stopped with code ${code}.`)),
    );
  });
}
