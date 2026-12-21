import type { Document, TurnPlace } from "./api";
import type { RecordedQuestionPlace } from "./conversations/questionPlace";
import type { DocumentFilter } from "./documents";

export interface WorkWallOptions {
  /** Read when asked, never kept: the Library is made after the modules that ask about walls. */
  library: () => {
    folders(): readonly {
      id: string;
      name: string;
      keepInside: boolean;
      boundFolderId?: string | null;
    }[];
    /** The nearest Folder keeping its work inside, from `folderId` up; `deleted` reads one in Recently deleted. */
    wallOf(folderId: string, deleted?: boolean): string | null;
    wallsOf(): ReadonlyMap<string, string | null>;
    treeDocumentIds(folderId: string): string[];
    allTreeDocumentIds(folderId: string): string[];
    assign(documentId: string, folderId: string): unknown;
  };
  documents: {
    ids(filter: DocumentFilter): string[];
    getMany(
      documentIds: readonly string[],
    ): (Pick<Document, "status" | "fileStatus"> &
      Partial<Pick<Document, "failure" | "pageCount">>)[];
    hasText?(documentIds: readonly string[]): boolean;
  };
  linkedFolders: {
    subtree(folderId: string): string[];
    list?(): readonly { id: string; linkedFolderId: string; relativePath: string }[];
  };
  /** The files IncarnaMind wrote from Notes in these Folders. */
  ownFiles: { writtenFrom(folderIds: readonly string[]): string[] };
  /** The Folder a Note is in: null in none, and once the Note is deleted. */
  folderOfNote(mindId: string | null): string | null;
  /**
   * The Folder a Question is asked in: its Note's, else its conversation's, null with neither.
   * Throws `NotFoundError` once that Note or conversation is deleted.
   */
  folderOfTurn(place: TurnPlace): string | null;
  /**
   * "Every Document" for a search with no Search scope: null when it is all of them. `focusOnly`:
   * `mindId` is only the Note in focus of a Question in the assistant (#3487).
   */
  unscopedDocuments(mindId: string | null, focusOnly?: boolean): string[] | null;
  /** Whether the User can read a Note now. */
  readableNote(mindId: string): boolean;
  /** A recorded Question's Note, Folder and deleted state, by id; null when gone or not a Question. */
  askedQuestion(questionId: string): RecordedQuestionPlace | null;
}

const NO_WALL = () => null;
const NO_OWNERS: readonly string[] = [];

export interface DiskFolderMeta {
  readonly id: string;
  readonly linkedFolderId: string;
  readonly relativePath: string;
}

export interface LibraryFolderMeta {
  readonly id: string;
  readonly parentId?: string | null;
  readonly keepInside: boolean;
  readonly boundFolderId?: string | null;
}

export interface DiskFolderOwnership {
  readonly diskById: ReadonlyMap<string, DiskFolderMeta>;
  /** Deepest bound Library Folder ids owning `file` on disk (empty when none is bound above it). */
  ownersOf(file: { linkedFolderId: string; relativeFolder: string }): readonly string[];
  /** Distinct kept-inside walls among `ownersOf(file)`. */
  wallsOf(file: { linkedFolderId: string; relativeFolder: string }): readonly string[];
  /** Character length of the deepest bound disk folder owning `file`, or -1 if unowned. */
  ownerDepthOf(file: { linkedFolderId: string; relativeFolder: string }): number;
  /** First kept-inside wall among `ownersOf(file)`, or null. */
  wallOf(file: { linkedFolderId: string; relativeFolder: string }): string | null;
  /** Deepest bound Library Folder ids owning disk folder `diskId`. */
  diskOwners(diskId: string): readonly string[];
  /** Distinct kept-inside walls owning disk folder `diskId`. */
  diskWalls(diskId: string): readonly string[];
}

interface BoundEntry {
  readonly relativePath: string;
  readonly owners: readonly string[];
  readonly walls: readonly string[];
}

/**
 * Builds a single-snapshot ownership lookup for folders on disk (#4866, #4863): assigns every
 * file or disk folder to the deepest disk folder at or above it in the same Linked folder that
 * one or more Library Folders are bound to, carrying all owning Library Folders and their walls.
 */
export function createDiskFolderOwnership(
  folders: readonly LibraryFolderMeta[],
  diskFolders: readonly DiskFolderMeta[],
  walls: ReadonlyMap<string, string | null>,
): DiskFolderOwnership {
  const diskById = new Map<string, DiskFolderMeta>(diskFolders.map((disk) => [disk.id, disk]));
  const boundByDiskId = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.boundFolderId) continue;
    const list = boundByDiskId.get(folder.boundFolderId);
    if (list) list.push(folder.id);
    else boundByDiskId.set(folder.boundFolderId, [folder.id]);
  }
  const byLinked = new Map<string, BoundEntry[]>();
  for (const disk of diskFolders) {
    const owners = boundByDiskId.get(disk.id);
    if (!owners) continue;
    const entryWalls: string[] = [];
    for (const id of owners) {
      const found = walls.get(id) ?? null;
      if (found !== null && !entryWalls.includes(found)) entryWalls.push(found);
    }
    const list = byLinked.get(disk.linkedFolderId);
    const entry: BoundEntry = { relativePath: disk.relativePath, owners, walls: entryWalls };
    if (list) list.push(entry);
    else byLinked.set(disk.linkedFolderId, [entry]);
  }
  for (const list of byLinked.values()) {
    list.sort((a, b) => b.relativePath.length - a.relativePath.length);
  }
  const cache = new Map<string, BoundEntry | null>();
  const match = (file: { linkedFolderId: string; relativeFolder: string }): BoundEntry | null => {
    const entries = byLinked.get(file.linkedFolderId);
    if (!entries) return null;
    const key = `${file.linkedFolderId}\0${file.relativeFolder}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    let found: BoundEntry | null = null;
    for (const entry of entries) {
      if (
        entry.relativePath === "" ||
        file.relativeFolder === entry.relativePath ||
        file.relativeFolder.startsWith(`${entry.relativePath}/`)
      ) {
        found = entry;
        break;
      }
    }
    cache.set(key, found);
    return found;
  };
  const ownersOf = (file: { linkedFolderId: string; relativeFolder: string }) =>
    match(file)?.owners ?? NO_OWNERS;
  const wallsOf = (file: { linkedFolderId: string; relativeFolder: string }) =>
    match(file)?.walls ?? NO_OWNERS;
  const ownerDepthOf = (file: { linkedFolderId: string; relativeFolder: string }) =>
    match(file)?.relativePath.length ?? -1;
  const wallOf = (file: { linkedFolderId: string; relativeFolder: string }) =>
    match(file)?.walls[0] ?? null;
  const diskOwners = (diskId: string) => {
    const disk = diskById.get(diskId);
    return disk
      ? ownersOf({ linkedFolderId: disk.linkedFolderId, relativeFolder: disk.relativePath })
      : NO_OWNERS;
  };
  const diskWalls = (diskId: string) => {
    const disk = diskById.get(diskId);
    return disk
      ? wallsOf({ linkedFolderId: disk.linkedFolderId, relativeFolder: disk.relativePath })
      : NO_OWNERS;
  };
  return { diskById, ownersOf, wallsOf, ownerDepthOf, wallOf, diskOwners, diskWalls };
}

/**
 * Builds a single-snapshot lookup for the wall an unsupported file on disk sits behind (#4853):
 * returns a constant null lookup without touching walls or folders on disk when no Folder keeps
 * its work inside.
 */
export function createUnsupportedFileWalls(
  folders: readonly LibraryFolderMeta[],
  readDiskFolders: () => readonly DiskFolderMeta[] | undefined,
  readWalls: () => ReadonlyMap<string, string | null>,
): (file: { linkedFolderId: string; relativeFolder: string }) => string | null {
  if (!folders.some((folder) => folder.keepInside)) return NO_WALL;
  if (!folders.some((folder) => Boolean(folder.boundFolderId))) return NO_WALL;
  const walls = readWalls();
  const diskFolders = readDiskFolders();
  if (!diskFolders || diskFolders.length === 0) return NO_WALL;
  const ownership = createDiskFolderOwnership(folders, diskFolders, walls);
  return ownership.wallOf;
}
