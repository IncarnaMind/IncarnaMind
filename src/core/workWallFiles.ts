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

/**
 * Builds a single-snapshot lookup for the wall an unsupported file on disk sits behind (#4853):
 * reads Folders, walls and folders on disk once, returning a fast lookup that assigns each file
 * to the deepest folder on disk above it (or holding it) that a Library Folder is bound to, and
 * sits it behind that Folder's wall. Returns a constant null lookup without touching walls or
 * folders on disk when no Folder keeps its work inside.
 */
export function createUnsupportedFileWalls(
  folders: readonly { id: string; keepInside: boolean; boundFolderId?: string | null }[],
  readDiskFolders: () =>
    | readonly { id: string; linkedFolderId: string; relativePath: string }[]
    | undefined,
  readWalls: () => ReadonlyMap<string, string | null>,
): (file: { linkedFolderId: string; relativeFolder: string }) => string | null {
  if (!folders.some((folder) => folder.keepInside)) return NO_WALL;
  const boundByDiskId = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.boundFolderId) continue;
    const list = boundByDiskId.get(folder.boundFolderId);
    if (list) list.push(folder.id);
    else boundByDiskId.set(folder.boundFolderId, [folder.id]);
  }
  if (boundByDiskId.size === 0) return NO_WALL;
  const walls = readWalls();
  const diskFolders = readDiskFolders();
  if (!diskFolders || diskFolders.length === 0) return NO_WALL;
  const byLinked = new Map<string, { relativePath: string; wall: string | null }[]>();
  let anyBoundWall = false;
  for (const disk of diskFolders) {
    const ids = boundByDiskId.get(disk.id);
    if (!ids) continue;
    let wall: string | null = null;
    for (const id of ids) {
      const found = walls.get(id) ?? null;
      if (found !== null) {
        wall = found;
        break;
      }
    }
    if (wall !== null) anyBoundWall = true;
    const list = byLinked.get(disk.linkedFolderId);
    const entry = { relativePath: disk.relativePath, wall };
    if (list) list.push(entry);
    else byLinked.set(disk.linkedFolderId, [entry]);
  }
  if (!anyBoundWall) return NO_WALL;
  for (const list of byLinked.values()) {
    list.sort((a, b) => b.relativePath.length - a.relativePath.length);
  }
  const cache = new Map<string, string | null>();
  return (file) => {
    const entries = byLinked.get(file.linkedFolderId);
    if (!entries) return null;
    const key = `${file.linkedFolderId}\0${file.relativeFolder}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    let wall: string | null = null;
    for (const entry of entries) {
      if (
        entry.relativePath === "" ||
        file.relativeFolder === entry.relativePath ||
        file.relativeFolder.startsWith(`${entry.relativePath}/`)
      ) {
        wall = entry.wall;
        break;
      }
    }
    cache.set(key, wall);
    return wall;
  };
}
