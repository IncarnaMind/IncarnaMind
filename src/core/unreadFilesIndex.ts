import type { UnsupportedFileMeta } from "./unreadFilesRule";
import type { DiskFolderMeta, DiskFolderOwnership, LibraryFolderMeta } from "./workWallFiles";

export type DiskIndex = ReadonlyMap<string, readonly DiskFolderMeta[]>;

export const isInsideDisk = (
  file: Pick<UnsupportedFileMeta, "linkedFolderId" | "relativeFolder">,
  disk: DiskFolderMeta,
): boolean =>
  disk.linkedFolderId === file.linkedFolderId &&
  (disk.relativePath === "" ||
    file.relativeFolder === disk.relativePath ||
    file.relativeFolder.startsWith(`${disk.relativePath}/`));

export function indexDisks(disks: readonly DiskFolderMeta[]): DiskIndex {
  const byLinked = new Map<string, DiskFolderMeta[]>();
  for (const disk of disks) {
    const list = byLinked.get(disk.linkedFolderId);
    if (list) list.push(disk);
    else byLinked.set(disk.linkedFolderId, [disk]);
  }
  for (const list of byLinked.values()) {
    list.sort((a, b) => b.relativePath.length - a.relativePath.length);
  }
  return byLinked;
}

export function deepestInIndex(file: UnsupportedFileMeta, index: DiskIndex): DiskFolderMeta | null {
  const list = index.get(file.linkedFolderId);
  if (!list) return null;
  for (const disk of list) {
    if (isInsideDisk(file, disk)) return disk;
  }
  return null;
}

export function anyInIndex(file: UnsupportedFileMeta, index: DiskIndex): boolean {
  const list = index.get(file.linkedFolderId);
  if (!list) return false;
  for (const disk of list) {
    if (isInsideDisk(file, disk)) return true;
  }
  return false;
}

/** Evaluates `include` once per distinct `(linkedFolderId, relativeFolder)` directory (#4884). */
export function filterByFolder(
  files: readonly UnsupportedFileMeta[],
  include: (file: UnsupportedFileMeta) => boolean,
): UnsupportedFileMeta[] {
  const decided = new Map<string, boolean>();
  return files.filter((file) => {
    const key = `${file.linkedFolderId}\0${file.relativeFolder}`;
    const cached = decided.get(key);
    if (cached !== undefined) return cached;
    const allow = include(file);
    decided.set(key, allow);
    return allow;
  });
}

export const ownedByOtherSubfolder = (
  file: UnsupportedFileMeta,
  matched: DiskFolderMeta,
  allowedLib: ReadonlySet<string>,
  ownership: DiskFolderOwnership,
): boolean =>
  ownership.ownerDepthOf(file) > matched.relativePath.length &&
  ownership.ownersOf(file).length > 0 &&
  !ownership.ownersOf(file).some((owner) => allowedLib.has(owner));

export function expandDescendants(
  roots: readonly string[],
  folders: readonly LibraryFolderMeta[],
  includeWalledChildren: boolean,
): Set<string> {
  const children = new Map<string, LibraryFolderMeta[]>();
  for (const folder of folders) {
    if (!folder.parentId) continue;
    const list = children.get(folder.parentId);
    if (list) list.push(folder);
    else children.set(folder.parentId, [folder]);
  }
  const out = new Set<string>(roots);
  const queue = [...out];
  for (let i = 0; i < queue.length; i += 1) {
    const kids = children.get(queue[i] as string);
    if (!kids) continue;
    for (const child of kids) {
      if ((includeWalledChildren || !child.keepInside) && !out.has(child.id)) {
        out.add(child.id);
        queue.push(child.id);
      }
    }
  }
  return out;
}

/** Disjoint roots of `allowedLib` whose SQLite `tree(root)` covers every Folder in `allowedLib` once. */
export function treeRootsOf(
  allowedLib: ReadonlySet<string>,
  libById: ReadonlyMap<string, LibraryFolderMeta>,
): string[] {
  const roots: string[] = [];
  for (const id of allowedLib) {
    const folder = libById.get(id);
    if (!folder || folder.keepInside || !folder.parentId || !allowedLib.has(folder.parentId)) {
      roots.push(id);
    }
  }
  return roots;
}

export function collectTreeDocuments(
  roots: readonly string[],
  readTree: (id: string) => string[],
): string[] {
  const seen = new Set<string>();
  for (const id of roots) {
    for (const docId of readTree(id)) seen.add(docId);
  }
  return [...seen];
}

export function collectDiskFolders(
  libIds: ReadonlySet<string>,
  filedDocIds: readonly string[],
  bareDiskIds: readonly string[],
  libById: ReadonlyMap<string, LibraryFolderMeta>,
  diskById: ReadonlyMap<string, DiskFolderMeta>,
  documentFolderIdsOf: (documentIds: readonly string[]) => ReadonlySet<string>,
): DiskFolderMeta[] {
  const ids = new Set<string>(bareDiskIds);
  for (const id of libIds) {
    const bound = libById.get(id)?.boundFolderId;
    if (bound) ids.add(bound);
  }
  if (filedDocIds.length > 0) {
    for (const diskId of documentFolderIdsOf(filedDocIds)) ids.add(diskId);
  }
  return [...ids].flatMap((id) => {
    const disk = diskById.get(id);
    return disk ? [disk] : [];
  });
}
