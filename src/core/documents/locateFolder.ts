import { basename } from "node:path";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
import { isInside, nameAt, pathIn } from "./files";
import { holdsAny } from "./folderReach";
import { FORGET_FILE_IDENTITY } from "./libraryHelpers";

interface FolderRow {
  id: string;
  path: string;
}

interface PlacedRow {
  id: string;
  relative_path: string;
  live: number;
  file_status: string;
}

export interface LocateDeps<Row extends FolderRow = FolderRow> {
  db: Database;
  getRow: (id: unknown) => Row;
  resolveFolder: (input: unknown) => Promise<string>;
  liveFolders: () => Row[];
  inAppsFolder: (path: string) => boolean;
  documentAt: (path: string) => { linked_folder_id: string | null; path: string } | undefined;
}

/**
 * Points a Linked folder at its new path on disk, re-checking liveness, overlaps and taken paths
 * inside the write transaction so a concurrent add or unlink cannot leave duplicate live folders
 * or mutate an unlinked one. Returns whether the path moved.
 */
export async function locateLinkedFolderOnDisk<Row extends FolderRow>(
  deps: LocateDeps<Row>,
  idInput: unknown,
  input: unknown,
): Promise<{ row: Row; moved: boolean }> {
  const row = deps.getRow(idInput);
  const path = await deps.resolveFolder(input);
  const name = nameAt(row.path);
  const checkOverlap = () => {
    const others = deps
      .liveFolders()
      .filter(
        (each) =>
          each.id !== row.id && (deps.inAppsFolder(row.path) || !deps.inAppsFolder(each.path)),
      );
    if (others.some((each) => isInside(each.path, path) || isInside(path, each.path))) {
      throw new InvalidInputError({ key: "error.linkedFolder.overlaps", values: { name } });
    }
  };
  const placedOf = () =>
    deps.db.all<PlacedRow>(
      `SELECT id, relative_path, deleted_at IS NULL AS live, file_status FROM documents
       WHERE linked_folder_id = ? AND relative_path IS NOT NULL`,
      [row.id],
    );
  const checkTaken = (live: readonly { relative_path: string }[]) => {
    const taken = live
      .map((each) => deps.documentAt(pathIn(path, each.relative_path)))
      .find((other) => other !== undefined && other.linked_folder_id !== row.id);
    if (taken) {
      throw new InvalidInputError({
        key: "error.linkedFolder.taken",
        values: { file: basename(taken.path) },
      });
    }
  };
  if (path === row.path) {
    deps.getRow(row.id);
    return { row, moved: false };
  }
  checkOverlap();
  const live = placedOf().filter((each) => each.live === 1);
  if (live.length > 0 && !(await holdsAny(path, live))) {
    throw new InvalidInputError({ key: "error.linkedFolder.notThis", values: { name } });
  }
  deps.db.transaction(() => {
    deps.getRow(row.id);
    checkOverlap();
    const placed = placedOf();
    checkTaken(placed.filter((each) => each.live === 1));
    deps.db.run("UPDATE linked_folders SET path = ? WHERE id = ?", [path, row.id]);
    // Each path is unique: set aside first, as one Document's new path may be another's old one.
    deps.db.run(
      `UPDATE documents SET path = 'locating:' || id, ${FORGET_FILE_IDENTITY}
       WHERE linked_folder_id = ? AND relative_path IS NOT NULL`,
      [row.id],
    );
    for (const each of placed) {
      deps.db.run("UPDATE documents SET path = ? WHERE id = ?", [
        pathIn(path, each.relative_path),
        each.id,
      ]);
    }
  });
  return { row, moved: true };
}
