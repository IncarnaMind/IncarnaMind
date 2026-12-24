import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Live `.tmp` paths currently being written by this process; startup cleanup never deletes them. */
const activeTempFiles = new Set<string>();

/** Records of runs this process started: the look for left ones runs beside them and never takes one. */
const ownRecords = new Set<string>();
export const isOwnRecord = (file: string): boolean => ownRecords.has(file);

/** Writes `data` to `target` atomically via a sibling temp file so abrupt exits never truncate it. */
export async function writeProcessRecord(
  folder: string,
  target: string,
  seq: number,
  data: string,
  isCurrent: () => boolean = () => true,
  beforeRename?: () => Promise<void>,
): Promise<void> {
  if (!isCurrent()) return;
  const tmp = `${target}.${seq}.tmp`;
  activeTempFiles.add(tmp);
  try {
    await mkdir(folder, { recursive: true });
    if (!isCurrent()) return;
    await writeFile(tmp, data);
    if (!isCurrent()) {
      await rm(tmp, { force: true }).catch(() => {});
      return;
    }
    if (beforeRename) await beforeRename();
    await rename(tmp, target);
  } catch (error: unknown) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  } finally {
    activeTempFiles.delete(tmp);
  }
}

/** Synchronous atomic replacement for shutdown paths that cannot await event-loop ticks. */
export function writeProcessRecordSync(
  folder: string,
  target: string,
  seq: number,
  data: string,
): void {
  const tmp = `${target}.${seq}.tmp`;
  activeTempFiles.add(tmp);
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(tmp, data);
    renameSync(tmp, target);
  } finally {
    activeTempFiles.delete(tmp);
  }
}

/** Removes abandoned `.tmp` files from prior runs and returns remaining `.json` record names. */
export async function listProcessRecordNames(folder: string): Promise<string[]> {
  let all: string[];
  try {
    all = await readdir(folder);
  } catch {
    return [];
  }
  for (const name of all) {
    if (!name.endsWith(".tmp")) continue;
    const full = join(folder, name);
    if (activeTempFiles.has(full)) continue;
    await rm(full, { force: true }).catch(() => {});
  }
  return all.filter((name) => name.endsWith(".json"));
}

/** Reads a JSON array from a process record file; returns null for a missing or empty file. */
export async function readProcessRecord(file: string): Promise<unknown[] | null> {
  let raw: string;
  try {
    raw = (await readFile(file, "utf8")).trim();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (raw === "") return null;
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

/** Tracks serialized atomic writes and cleanup for one running process tree's record file. */
export function createProcessRecordWriter(folder: string | undefined, pid: number | undefined) {
  const noted = folder && pid !== undefined ? join(folder, `${pid}.json`) : null;
  let noting = Promise.resolve();
  let writeSeq = 0;
  let inFlight = 0;
  let syncSnapshot: { seq: number; data: string } | null = null;
  return {
    note(entries: readonly unknown[]): void {
      if (!noted || !folder) return;
      ownRecords.add(noted);
      const data = JSON.stringify(entries);
      const seq = ++writeSeq;
      syncSnapshot = null;
      noting = noting
        .then(async () => {
          if (seq !== writeSeq) return;
          inFlight += 1;
          try {
            await writeProcessRecord(folder, noted, seq, data, () => seq === writeSeq);
          } finally {
            inFlight -= 1;
            // Re-apply a synchronous shutdown snapshot if an already-dispatched rename could have raced it.
            if (inFlight === 0 && syncSnapshot !== null && syncSnapshot.seq === writeSeq) {
              const latest = syncSnapshot;
              syncSnapshot = null;
              writeProcessRecordSync(folder, noted, ++writeSeq, latest.data);
            }
          }
        })
        .catch((error: unknown) => console.warn("Could not note what a run started:", error));
    },
    noteSync(entries: readonly unknown[]): void {
      if (!noted || !folder || entries.length === 0) return;
      ownRecords.add(noted);
      const data = JSON.stringify(entries);
      const seq = ++writeSeq;
      syncSnapshot = inFlight > 0 ? { seq, data } : null;
      try {
        writeProcessRecordSync(folder, noted, seq, data);
      } catch (error: unknown) {
        console.warn("Could not note what a run started:", error);
      }
    },
    async forget(when = true): Promise<void> {
      await noting;
      if (!noted || !when) return;
      await rm(noted, { force: true }).catch((error: unknown) =>
        console.warn("Could not forget what a run started:", error),
      );
      ownRecords.delete(noted);
    },
  };
}
