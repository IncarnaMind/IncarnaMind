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
  createDiskFolderOwnership,
  type DiskFolderMeta,
  type DiskFolderOwnership,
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

const isInsideDisk = (
  file: Pick<UnsupportedFileMeta, "linkedFolderId" | "relativeFolder">,
  disk: DiskFolderMeta,
): boolean =>
  disk.linkedFolderId === file.linkedFolderId &&
  (disk.relativePath === "" ||
    file.relativeFolder === disk.relativePath ||
    file.relativeFolder.startsWith(`${disk.relativePath}/`));

const deepestMatchedDisk = (
  file: UnsupportedFileMeta,
  disks: readonly DiskFolderMeta[],
): DiskFolderMeta | null => {
  let deepest: DiskFolderMeta | null = null;
  for (const disk of disks) {
    if (
      isInsideDisk(file, disk) &&
      (!deepest || disk.relativePath.length > deepest.relativePath.length)
    ) {
      deepest = disk;
    }
  }
  return deepest;
};

const ownedByOtherSubfolder = (
  file: UnsupportedFileMeta,
  matched: DiskFolderMeta,
  allowedLib: ReadonlySet<string>,
  ownership: DiskFolderOwnership,
): boolean =>
  ownership.ownerDepthOf(file) > matched.relativePath.length &&
  ownership.ownersOf(file).length > 0 &&
  !ownership.ownersOf(file).some((owner) => allowedLib.has(owner));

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

function expandDescendants(
  roots: readonly string[],
  folders: readonly LibraryFolderMeta[],
  includeWalledChildren: boolean,
  treeFolderIds: (id: string) => string[],
): Set<string> {
  if (!includeWalledChildren) return new Set(roots.flatMap((root) => treeFolderIds(root)));
  const out = new Set<string>(roots);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && out.has(folder.parentId) && !out.has(folder.id)) {
        out.add(folder.id);
        grew = true;
      }
    }
  }
  return out;
}

function collectDiskFolders(
  libIds: ReadonlySet<string>,
  bareDiskIds: readonly string[],
  libById: ReadonlyMap<string, LibraryFolderMeta>,
  diskById: ReadonlyMap<string, DiskFolderMeta>,
  deps: Pick<UnreadFilesRuleDeps, "treeDocumentIds" | "allTreeDocumentIds" | "documentFolderIdsOf">,
  includeAllTree: boolean,
): DiskFolderMeta[] {
  const ids = new Set<string>(bareDiskIds);
  const filedDocIds: string[] = [];
  for (const id of libIds) {
    const bound = libById.get(id)?.boundFolderId;
    if (bound) ids.add(bound);
    filedDocIds.push(...(includeAllTree ? deps.allTreeDocumentIds(id) : deps.treeDocumentIds(id)));
  }
  if (filedDocIds.length > 0) {
    for (const diskId of deps.documentFolderIdsOf(filedDocIds)) ids.add(diskId);
  }
  return [...ids].flatMap((id) => {
    const disk = diskById.get(id);
    return disk ? [disk] : [];
  });
}

function resolveAllScopeDocuments(
  scope: SearchScope,
  allowedLib: ReadonlySet<string>,
  bareDiskIds: readonly string[],
  deps: Pick<UnreadFilesRuleDeps, "allTreeDocumentIds" | "diskSubtree" | "documentIds">,
): string[] {
  const merged = new Set<string>(scope.documentIds);
  for (const id of allowedLib) {
    for (const docId of deps.allTreeDocumentIds(id)) merged.add(docId);
  }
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
  const folders = deps.libraryFolders();
  const libById = new Map(folders.map((folder) => [folder.id, folder]));
  const walls = deps.wallsOf();
  const diskList = deps.diskFolders();
  const unsupported = deps.unsupportedFiles();

  if (place.kind === "all") {
    if (place.scope === null || !hasSearchScope(place.scope)) {
      return sortUnread([...deps.unreadDocuments(undefined), ...unsupported.map(toUnreadFile)]);
    }
    const ownership = createDiskFolderOwnership(folders, diskList, walls);
    const namedLib = place.scope.folderIds.filter((id) => libById.has(id));
    const allowedLib = expandDescendants(namedLib, folders, true, deps.treeFolderIds);
    const boundOfAllowed = new Set<string>();
    for (const id of allowedLib) {
      const bound = libById.get(id)?.boundFolderId;
      if (bound) boundOfAllowed.add(bound);
    }
    const bareDiskIds = place.scope.folderIds.filter(
      (id) => ownership.diskById.has(id) && !boundOfAllowed.has(id),
    );
    const docIds = resolveAllScopeDocuments(place.scope, allowedLib, bareDiskIds, deps);
    const unreadDocs = docIds.length > 0 ? deps.unreadDocuments(docIds) : [];

    if (place.scope.folderIds.length === 0 || unsupported.length === 0) {
      return sortUnread(unreadDocs);
    }
    const allowedWalls = new Set<string>();
    for (const id of allowedLib) {
      const w = walls.get(id) ?? null;
      if (w !== null) allowedWalls.add(w);
    }
    const libDisks =
      allowedLib.size > 0
        ? collectDiskFolders(allowedLib, [], libById, ownership.diskById, deps, true)
        : [];
    const bareDisks = bareDiskIds
      .map((id) => ownership.diskById.get(id))
      .filter((disk): disk is DiskFolderMeta => disk !== undefined);

    const files = unsupported.filter((file) => {
      const fOwners = ownership.ownersOf(file);
      const fWalls = ownership.wallsOf(file);
      for (const disk of bareDisks) {
        if (!isInsideDisk(file, disk)) continue;
        const dOwners = ownership.diskOwners(disk.id);
        if (dOwners.length === 0) return true;
        if (
          fOwners.length === 0 ||
          fOwners.some((owner) => dOwners.includes(owner) || allowedLib.has(owner))
        ) {
          return true;
        }
      }
      const matched = deepestMatchedDisk(file, libDisks);
      if (matched === null) return false;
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
    if (unsupported.length === 0) return sortUnread(unreadDocs);
    const ownership = createDiskFolderOwnership(folders, diskList, walls);
    if (ownWall === null) {
      const files = unsupported.filter((file) => ownership.wallsOf(file).length === 0);
      return sortUnread([...unreadDocs, ...files.map(toUnreadFile)]);
    }
    const allowedLib = expandDescendants([ownWall], folders, false, deps.treeFolderIds);
    const libDisks = collectDiskFolders(allowedLib, [], libById, ownership.diskById, deps, false);
    const files = unsupported.filter((file) => {
      const matched = deepestMatchedDisk(file, libDisks);
      const fWalls = ownership.wallsOf(file);
      return (
        matched !== null &&
        (fWalls.length === 0 || fWalls.includes(ownWall)) &&
        !ownedByOtherSubfolder(file, matched, allowedLib, ownership)
      );
    });
    return sortUnread([...unreadDocs, ...files.map(toUnreadFile)]);
  }

  const docIds = deps.scopeDocuments(scope, place.mindId);
  const unreadDocs = deps.unreadDocuments(docIds ?? undefined);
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

  const ownership = createDiskFolderOwnership(folders, diskList, walls);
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
  const allowedLib = expandDescendants(namedLib, folders, false, deps.treeFolderIds);
  const scopeDisks = collectDiskFolders(
    allowedLib,
    namedDisk,
    libById,
    ownership.diskById,
    deps,
    false,
  );
  if (scopeDisks.length === 0) return sortUnread(unreadDocs);

  const namedDisks = namedDisk
    .map((id) => ownership.diskById.get(id))
    .filter((disk): disk is DiskFolderMeta => disk !== undefined);
  const files = unsupported.filter((file) => {
    const matched = deepestMatchedDisk(file, scopeDisks);
    if (matched === null) return false;
    const fWalls = ownership.wallsOf(file);
    if (fWalls.length > 0 && !fWalls.some((w) => allowedWalls.has(w))) return false;
    if (namedDisks.some((disk) => isInsideDisk(file, disk))) return true;
    return namedLib.length === 0 || !ownedByOtherSubfolder(file, matched, allowedLib, ownership);
  });
  return sortUnread([...unreadDocs, ...files.map(toUnreadFile)]);
}
