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

/**
 * The wall an unsupported file on disk sits behind (#4853): it belongs to the deepest folder on
 * disk above it (or holding it) that a Library Folder is bound to, and sits behind that Folder's
 * wall (`wallOf`); null when no bound Folder covers it or that Folder is behind no wall.
 */
export function wallOfUnsupportedFile(
  file: { linkedFolderId: string; relativeFolder: string },
  folders: readonly { id: string; boundFolderId?: string | null }[],
  diskFolders: readonly { id: string; linkedFolderId: string; relativePath: string }[] | undefined,
  wallOf: (folderId: string) => string | null,
): string | null {
  if (!diskFolders || diskFolders.length === 0) return null;
  const boundByDiskId = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.boundFolderId) continue;
    const list = boundByDiskId.get(folder.boundFolderId);
    if (list) list.push(folder.id);
    else boundByDiskId.set(folder.boundFolderId, [folder.id]);
  }
  if (boundByDiskId.size === 0) return null;
  let deepestPath: string | null = null;
  let deepestIds: string[] = [];
  for (const disk of diskFolders) {
    if (disk.linkedFolderId !== file.linkedFolderId) continue;
    const ids = boundByDiskId.get(disk.id);
    if (!ids) continue;
    const covers =
      disk.relativePath === "" ||
      file.relativeFolder === disk.relativePath ||
      file.relativeFolder.startsWith(`${disk.relativePath}/`);
    if (!covers) continue;
    if (deepestPath === null || disk.relativePath.length > deepestPath.length) {
      deepestPath = disk.relativePath;
      deepestIds = ids;
    }
  }
  for (const id of deepestIds) {
    const wall = wallOf(id);
    if (wall !== null) return wall;
  }
  return null;
}
