/**
 * How many Documents each Folder holds (#240). Pure: no store, no bridge, so the tests import it.
 */

import type { Document, DocumentGroupAssignment, LibraryGroup } from "../../core/api";

/**
 * How many Documents each Folder holds, its sub-Folders included, counted as
 * the Library page lists them: those filed in it or in a Folder inside it.
 */
export function folderCounts(
  folders: readonly LibraryGroup[],
  documents: readonly Document[],
  assignments: readonly Pick<DocumentGroupAssignment, "documentId" | "groupId">[],
): Map<string, number> {
  const folderOf = new Map(assignments.map((each) => [each.documentId, each.groupId]));
  return treeCounts(
    folders,
    documents.flatMap((document) => {
      const id = folderOf.get(document.id) ?? null;
      return id === null ? [] : [{ folderId: id }];
    }),
  );
}

/**
 * How many of these things each Folder holds, its sub-Folders included: each
 * with the Folder it is in, so a thing in a sub-Folder counts for it too.
 */
export function treeCounts<T extends { id: string; parentId: string | null }>(
  folders: readonly T[],
  items: readonly { folderId: string }[],
): Map<string, number> {
  const known = new Set(folders.map((folder) => folder.id));
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (folder.parentId !== null && known.has(folder.parentId))
      children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder.id]);
  }
  const direct = new Map<string, number>();
  for (const item of items) {
    if (known.has(item.folderId)) direct.set(item.folderId, (direct.get(item.folderId) ?? 0) + 1);
  }
  const counted = new Map<string, number>();
  const count = (id: string, seen: Set<string>): number => {
    const held = counted.get(id);
    if (held !== undefined) return held;
    if (seen.has(id)) return 0;
    seen.add(id);
    const total =
      (direct.get(id) ?? 0) +
      (children.get(id) ?? []).reduce((sum, child) => sum + count(child, seen), 0);
    counted.set(id, total);
    return total;
  };
  for (const folder of folders) count(folder.id, new Set());
  return counted;
}
