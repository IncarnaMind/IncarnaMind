/**
 * The one rule for which unreadable files (Documents that failed/have no text/are partial AND
 * unsupported files on disk) a place may name (#4866, #4863).
 *
 * A file inside a Folder that keeps its work inside is named only to that Folder's own notes and
 * pages, and on All (the person's own view of everything). An AI outside that Folder is never told
 * its name. A Folder's page leaves out files in subfolders that belong to another Folder; a plain
 * Folder around a Linked folder counts unreadable files at that Linked folder's own level; a disk
 * folder inside a kept-inside Folder chosen on All counts its own unreadable files; an unfiled
 * Linked folder's page on All lists unreadable files under kept-inside subfolders, as it lists
 * their Documents.
 */
import { folderScope, hasSearchScope } from "../shared/searchScope";
import { explicitWalledFolderScope } from "./answers/scopeLine";
import type { SearchScope, UnreadFile } from "./api";
import type { DocumentFilter } from "./documents";
import {
  anyInIndex,
  collectDiskFolders,
  collectTreeDocuments,
  deepestInIndex,
  expandDescendants,
  filterByFolder,
  indexDisks,
  isInsideDisk,
  ownedByOtherSubfolder,
  treeRootsOf,
} from "./unreadFilesIndex";
import {
  createDiskFolderOwnership,
  type DiskFolderMeta,
  type LibraryFolderMeta,
} from "./workWallFiles";

export interface UnsupportedFileMeta {
  readonly path: string;
  readonly name: string;
  readonly extension: string;
  readonly linkedFolderId: string;
  readonly relativeFolder: string;
}

export interface AnswerUnreadPlace {
  readonly mindId: string | null;
  readonly wallId?: string | null;
}

export type UnreadPlace =
  | { readonly kind: "all"; readonly scope: SearchScope | null }
  | {
      readonly kind: "note";
      readonly mindId: string | null;
      /** Explicit wall override when a conversation is filed in a Folder without a Note. */
      readonly wallId?: string | null;
      readonly scope: SearchScope | null;
    };

export interface UnreadFilesRuleDeps {
  libraryFolders(): readonly LibraryFolderMeta[];
  wallsOf(): ReadonlyMap<string, string | null>;
  treeFolderIds(folderId: string): string[];
  treeDocumentIds(folderId: string): string[];
  allTreeDocumentIds(folderId: string): string[];
  diskFolders(): readonly DiskFolderMeta[];
  diskSubtree(folderId: string): string[];
  documentIds(filter: DocumentFilter): string[];
  documentFolderIdsOf(documentIds: readonly string[]): ReadonlySet<string>;
  unreadDocuments(documentIds?: readonly string[]): UnreadFile[];
  unsupportedFiles(): readonly UnsupportedFileMeta[];
  scopeDocuments(scope: SearchScope | null, mindId: string | null): string[] | null;
  constrainedScope(scope: SearchScope, mindId: string | null): SearchScope;
  walledFolder(mindId: string | null): string | null;
  walledFolderId(folderId: string | null): string | null;
}

const toUnreadFile = (file: UnsupportedFileMeta): UnreadFile => ({
  id: file.path,
  name: file.name,
  reason: "format",
  extension: file.extension,
  documentId: null,
  pages: [],
});

const sortUnread = (files: readonly UnreadFile[]): UnreadFile[] =>
  [...files].sort(
    (a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.id.localeCompare(b.id),
  );

function resolveAllScopeDocuments(
  scope: SearchScope,
  libDocIds: readonly string[],
  bareDiskIds: readonly string[],
  deps: Pick<UnreadFilesRuleDeps, "diskSubtree" | "documentIds">,
): string[] {
  const merged = new Set<string>(scope.documentIds);
  for (const docId of libDocIds) merged.add(docId);
  if (bareDiskIds.length > 0) {
    const subtree = bareDiskIds.flatMap((id) => deps.diskSubtree(id));
    for (const docId of deps.documentIds({ folderIds: subtree })) merged.add(docId);
  }
  for (const tagId of scope.tagIds) {
    for (const docId of deps.documentIds({ tagId })) merged.add(docId);
  }
  return [...merged];
}

/** Returns every unreadable Document and unsupported file that `place` is allowed to name. */
export function unreadFilesFor(place: UnreadPlace, deps: UnreadFilesRuleDeps): UnreadFile[] {
  if (place.kind === "all") {
    if (place.scope === null || !hasSearchScope(place.scope)) {
      return sortUnread([
        ...deps.unreadDocuments(undefined),
        ...deps.unsupportedFiles().map(toUnreadFile),
      ]);
    }
    const folders = deps.libraryFolders();
    const libById = new Map(folders.map((folder) => [folder.id, folder]));
    const namedLib = place.scope.folderIds.filter((id) => libById.has(id));
    const allowedLib = expandDescendants(namedLib, folders, true);
    const boundOfAllowed = new Set<string>();
    for (const id of allowedLib) {
      const bound = libById.get(id)?.boundFolderId;
      if (bound) boundOfAllowed.add(bound);
    }
    const maybeBare = place.scope.folderIds.filter(
      (id) => !libById.has(id) && !boundOfAllowed.has(id),
    );
    let diskList: readonly DiskFolderMeta[] | null = null;
    const readDisks = () => {
      diskList ??= deps.diskFolders();
      return diskList;
    };
    const bareDiskIds =
      maybeBare.length > 0
        ? (() => {
            const diskIds = new Set(readDisks().map((disk) => disk.id));
            return maybeBare.filter((id) => diskIds.has(id));
          })()
        : [];
    const libDocIds =
      allowedLib.size > 0
        ? collectTreeDocuments(treeRootsOf(allowedLib, libById), deps.allTreeDocumentIds)
        : [];
    const docIds = resolveAllScopeDocuments(place.scope, libDocIds, bareDiskIds, deps);
    const unreadDocs = docIds.length > 0 ? deps.unreadDocuments(docIds) : [];
    const unsupported = deps.unsupportedFiles();

    if (place.scope.folderIds.length === 0 || unsupported.length === 0) {
      return sortUnread(unreadDocs);
    }
    const walls = deps.wallsOf();
    const ownership = createDiskFolderOwnership(folders, readDisks(), walls);
    const allowedWalls = new Set<string>();
    for (const id of allowedLib) {
      const w = walls.get(id) ?? null;
      if (w !== null) allowedWalls.add(w);
    }
    const libIndex =
      allowedLib.size > 0
        ? indexDisks(
            collectDiskFolders(
              allowedLib,
              libDocIds,
              [],
              libById,
              ownership.diskById,
              deps.documentFolderIdsOf,
            ),
          )
        : new Map<string, readonly DiskFolderMeta[]>();
    const bareIndex = indexDisks(
      bareDiskIds
        .map((id) => ownership.diskById.get(id))
        .filter((disk): disk is DiskFolderMeta => disk !== undefined),
    );

    const files = filterByFolder(unsupported, (file) => {
      const bareList = bareIndex.get(file.linkedFolderId);
      if (bareList) {
        for (const disk of bareList) {
          if (!isInsideDisk(file, disk)) continue;
          const dOwners = ownership.diskOwners(disk.id);
          if (dOwners.length === 0) return true;
          const fOwners = ownership.ownersOf(file);
          if (
            fOwners.length === 0 ||
            fOwners.some((owner) => dOwners.includes(owner) || allowedLib.has(owner))
          ) {
            return true;
          }
        }
      }
      const matched = deepestInIndex(file, libIndex);
      if (matched === null) return false;
      const fWalls = ownership.wallsOf(file);
      if (fWalls.length > 0 && !fWalls.some((w) => allowedWalls.has(w))) return false;
      return !ownedByOtherSubfolder(file, matched, allowedLib, ownership);
    });
    return sortUnread([...unreadDocs, ...files.map(toUnreadFile)]);
  }

  // Note / Check / Question: strictly governed by kept-inside Folder walls.
  const ownWall =
    place.wallId !== undefined
      ? place.wallId
      : place.mindId === null
        ? null
        : deps.walledFolder(place.mindId);
  const scope = place.scope;
  const scoped = scope !== null && hasSearchScope(scope);

  if (!scoped) {
    const docIds =
      ownWall !== null
        ? deps.scopeDocuments(folderScope(ownWall), place.mindId)
        : deps.scopeDocuments(null, place.mindId);
    const unreadDocs = deps.unreadDocuments(docIds ?? undefined);
    const unsupported = deps.unsupportedFiles();
    if (unsupported.length === 0) return sortUnread(unreadDocs);
    const folders = deps.libraryFolders();
    if (ownWall === null) {
      if (!folders.some((folder) => folder.keepInside)) {
        return sortUnread([...unreadDocs, ...unsupported.map(toUnreadFile)]);
      }
      const ownership = createDiskFolderOwnership(folders, deps.diskFolders(), deps.wallsOf());
      const files = filterByFolder(unsupported, (file) => ownership.wallsOf(file).length === 0);
      return sortUnread([...unreadDocs, ...files.map(toUnreadFile)]);
    }
    const libById = new Map(folders.map((folder) => [folder.id, folder]));
    const ownership = createDiskFolderOwnership(folders, deps.diskFolders(), deps.wallsOf());
    const allowedLib = expandDescendants([ownWall], folders, false);
    const libDocIds = collectTreeDocuments(treeRootsOf(allowedLib, libById), deps.treeDocumentIds);
    const libIndex = indexDisks(
      collectDiskFolders(
        allowedLib,
        libDocIds,
        [],
        libById,
        ownership.diskById,
        deps.documentFolderIdsOf,
      ),
    );
    const files = filterByFolder(unsupported, (file) => {
      const matched = deepestInIndex(file, libIndex);
      if (matched === null) return false;
      const fWalls = ownership.wallsOf(file);
      return (
        (fWalls.length === 0 || fWalls.includes(ownWall)) &&
        !ownedByOtherSubfolder(file, matched, allowedLib, ownership)
      );
    });
    return sortUnread([...unreadDocs, ...files.map(toUnreadFile)]);
  }

  const docIds = deps.scopeDocuments(scope, place.mindId);
  const unreadDocs = deps.unreadDocuments(docIds ?? undefined);
  const unsupported = deps.unsupportedFiles();
  if (unsupported.length === 0) return sortUnread(unreadDocs);

  const explicitWall =
    place.mindId === null &&
    ownWall === null &&
    explicitWalledFolderScope(scope, null, deps.walledFolderId);
  const effective =
    ownWall !== null
      ? deps.constrainedScope(scope, place.mindId)
      : explicitWall
        ? scope
        : deps.constrainedScope(scope, null);
  if (effective.folderIds.length === 0) return sortUnread(unreadDocs);

  const folders = deps.libraryFolders();
  const libById = new Map(folders.map((folder) => [folder.id, folder]));
  const ownership = createDiskFolderOwnership(folders, deps.diskFolders(), deps.wallsOf());
  const allowedWalls = new Set<string>();
  if (ownWall !== null) {
    allowedWalls.add(ownWall);
  } else if (explicitWall) {
    for (const id of effective.folderIds) {
      const w = deps.walledFolderId(id);
      if (w !== null) allowedWalls.add(w);
    }
  }
  const namedLib = effective.folderIds.filter((id) => libById.has(id));
  const namedDisk = effective.folderIds.filter((id) => ownership.diskById.has(id));
  const allowedLib = expandDescendants(namedLib, folders, false);
  const libDocIds =
    allowedLib.size > 0
      ? collectTreeDocuments(treeRootsOf(allowedLib, libById), deps.treeDocumentIds)
      : [];
  const scopeDisks = collectDiskFolders(
    allowedLib,
    libDocIds,
    namedDisk,
    libById,
    ownership.diskById,
    deps.documentFolderIdsOf,
  );
  if (scopeDisks.length === 0) return sortUnread(unreadDocs);

  const scopeIndex = indexDisks(scopeDisks);
  const namedDiskIndex = indexDisks(
    namedDisk
      .map((id) => ownership.diskById.get(id))
      .filter((disk): disk is DiskFolderMeta => disk !== undefined),
  );
  const files = filterByFolder(unsupported, (file) => {
    const matched = deepestInIndex(file, scopeIndex);
    if (matched === null) return false;
    const fWalls = ownership.wallsOf(file);
    if (fWalls.length > 0 && !fWalls.some((w) => allowedWalls.has(w))) return false;
    if (anyInIndex(file, namedDiskIndex)) return true;
    return namedLib.length === 0 || !ownedByOtherSubfolder(file, matched, allowedLib, ownership);
  });
  return sortUnread([...unreadDocs, ...files.map(toUnreadFile)]);
}
