import { opendir } from "node:fs/promises";
import { join } from "node:path";
import type { LinkedFolder } from "../api";
import type { Database } from "../storage";
import { iCloudStubTarget, isFolder, pathIn, probeFolder, statFile } from "./files";

/** At most this many of a Linked folder's files are looked for in a folder offered as its new place. */
const LOCATE_SAMPLE = 100;

/** What a system or tool puts in a folder by itself: ignored names don't keep a folder from being empty. */
const IGNORED_NAMES = new Set(["desktop.ini", "Thumbs.db", "node_modules"]);

/** Cap on empty subfolders inspected so a huge skeleton never stalls a probe. */
const MAX_EMPTY_DIRS = 500;

/** Deleting the one file of a folder is an ordinary thing to do; its files all going at once isn't. */
const FILES_THAT_GO_TOGETHER = 2;

interface Placed {
  relative_path: string;
  file_status: string;
}

interface Row {
  id: string;
  path: string;
}

const isIgnoredEntry = (name: string): boolean =>
  (name.startsWith(".") && iCloudStubTarget(name) === null) ||
  name.startsWith("~$") ||
  IGNORED_NAMES.has(name);

async function isEmptyFolder(path: string): Promise<boolean> {
  const pending = [path];
  let dirs = 0;
  try {
    while (pending.length > 0) {
      const dir = pending.pop();
      if (dir === undefined) break;
      if (++dirs > MAX_EMPTY_DIRS) return false;
      for await (const entry of await opendir(dir)) {
        if (isIgnoredEntry(entry.name)) continue;
        if (!entry.isDirectory()) return false;
        pending.push(join(dir, entry.name));
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Those whose file was last seen first: the others may be missing wherever the folder is. */
const sampleOf = (documents: readonly Placed[]) =>
  [...documents]
    .sort((a, b) => Number(a.file_status === "missing") - Number(b.file_status === "missing"))
    .slice(0, LOCATE_SAMPLE);

const holds = async (folder: string, { relative_path }: Placed): Promise<boolean> =>
  (await statFile(pathIn(folder, relative_path)).catch(() => undefined)) !== undefined;

/**
 * Whether `folder` holds one of a Linked folder's files at its relative path: enough to tell the
 * folder it moved to from a wrong one, which would leave all of them missing.
 */
export async function holdsAny(folder: string, documents: readonly Placed[]): Promise<boolean> {
  for (const each of sampleOf(documents)) if (await holds(folder, each)) return true;
  return false;
}

/** Whether it holds at least half of them: enough to say unasked that it is that Linked folder. */
async function holdsMost(folder: string, documents: readonly Placed[]): Promise<boolean> {
  const sample = sampleOf(documents);
  let left = Math.ceil(sample.length / 2);
  if (left === 0) return false;
  for (const each of sample) if ((await holds(folder, each)) && --left === 0) return true;
  return false;
}

/**
 * Which Linked folders can be reached. One whose files all went at once, and is still there with
 * nothing in it, counts as one that can't: a drive or share that isn't connected leaves its empty
 * folder behind, and its files would all be taken as deleted (#5078).
 */
export function createFolderReach({ db, now }: { db: Database; now(): string }) {
  const emptied = new Set<string>();
  const confirmed = new Map<string, number>();

  const hadFiles = ({ id }: Row): boolean => {
    const had = db.get<{ files: number }>(
      `SELECT count(*) AS files FROM documents
       WHERE linked_folder_id = ? AND deleted_at IS NULL AND file_status <> 'missing'`,
      [id],
    );
    return (had?.files ?? 0) >= FILES_THAT_GO_TOGETHER;
  };

  /** True when the folder has live Documents and every one of them is currently `missing`. */
  const allMissing = (id: string): boolean => {
    const counts = db.get<{ total: number; present: number }>(
      `SELECT count(*) AS total,
              sum(CASE WHEN file_status <> 'missing' THEN 1 ELSE 0 END) AS present
       FROM documents
       WHERE linked_folder_id = ? AND deleted_at IS NULL`,
      [id],
    );
    return (counts?.total ?? 0) > 0 && (counts?.present ?? 0) === 0;
  };

  /** Gives the Documents of a Linked folder in the statuses `from` the status `to`. Returns their ids. */
  const setFiles = (id: string, from: readonly string[], to: "unavailable" | "missing") => {
    const at = now();
    return db
      .all<{ id: string }>(
        `UPDATE documents SET file_status = ?, updated_at = ?
         WHERE linked_folder_id = ? AND deleted_at IS NULL
           AND file_status IN (SELECT value FROM json_each(?))
         RETURNING id`,
        [to, at, id, JSON.stringify(from)],
      )
      .map((each) => each.id);
  };

  return {
    async probe(row: Row): Promise<Awaited<ReturnType<typeof probeFolder>> | "emptied"> {
      // Read before anything is waited for: the core may close meanwhile.
      const had = hadFiles(row);
      const stamp = confirmed.get(row.id) ?? 0;
      const probed = await probeFolder(row.path);
      if (
        probed !== "ok" ||
        !had ||
        (confirmed.get(row.id) ?? 0) !== stamp ||
        !(await isEmptyFolder(row.path)) ||
        (confirmed.get(row.id) ?? 0) !== stamp
      ) {
        emptied.delete(row.id);
        return probed;
      }
      emptied.add(row.id);
      return "emptied";
    },

    allMissing,

    /** Whether it went without an event, as a drive unplugged does. */
    async wentAway(row: Row): Promise<boolean> {
      const had = hadFiles(row);
      return !(await isFolder(row.path)) || (had && (await isEmptyFolder(row.path)));
    },

    isEmptied: (id: string | null): boolean => id !== null && emptied.has(id),

    of: (id: string): Pick<LinkedFolder, "emptied"> => (emptied.has(id) ? { emptied: true } : {}),

    /** Its Documents stay searchable, but can't be opened. Returns the ones that could be. */
    outOfReach: (id: string): string[] => setFiles(id, ["available"], "unavailable"),

    /** The User says it is really empty: its files are missing. Returns their Documents. */
    reallyEmpty(id: string): string[] {
      confirmed.set(id, (confirmed.get(id) ?? 0) + 1);
      return emptied.delete(id) ? setFiles(id, ["available", "unavailable"], "missing") : [];
    },

    forget: (id: string): boolean => emptied.delete(id),

    /**
     * The one of these Linked folders, out of reach where they were, that `folder` holds the files
     * of; not one that can't be located there, a file in it being a Document of its own already.
     */
    async movedTo(folder: string, unreachable: readonly Row[]): Promise<string | null> {
      for (const { id } of unreachable) {
        const placed = db.all<Placed>(
          `SELECT relative_path, file_status FROM documents
           WHERE linked_folder_id = ? AND deleted_at IS NULL AND relative_path IS NOT NULL`,
          [id],
        );
        const taken = placed.some((each) =>
          db.get("SELECT 1 FROM documents WHERE path = ? AND deleted_at IS NULL", [
            pathIn(folder, each.relative_path),
          ]),
        );
        if (!taken && (await holdsMost(folder, placed))) return id;
      }
      return null;
    },
  };
}
