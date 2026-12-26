import type { DocumentGroupAssignment, Folder } from "../../core/api";

/** The parts of a Folder the tree reads: one of a Linked folder's Folders, or an in-app Folder. */
export interface TreeFolder {
  id: string;
  name: string;
  parentId: string | null;
}

/** A Folder in the tree, with its sub-Folders. */
export interface FolderNode<T extends TreeFolder = Folder> {
  folder: T;
  /** 0 at the top level. */
  depth: number;
  children: FolderNode<T>[];
}

/**
 * Builds the tree from the core's flat list, keeping its order among siblings.
 * A Folder whose parent isn't in the list shows at the top level.
 */
export function buildFolderTree<T extends TreeFolder>(folders: readonly T[]): FolderNode<T>[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const children = new Map<string | null, T[]>();
  for (const folder of folders) {
    const parentId = folder.parentId !== null && byId.has(folder.parentId) ? folder.parentId : null;
    const siblings = children.get(parentId) ?? [];
    siblings.push(folder);
    children.set(parentId, siblings);
  }
  const build = (parentId: string | null, depth: number): FolderNode<T>[] =>
    (children.get(parentId) ?? []).map((folder) => ({
      folder,
      depth,
      children: build(folder.id, depth + 1),
    }));
  return build(null, 0);
}

/** Every Folder in the tree, depth first: the order an indented list shows them in. */
export function flattenFolderTree<T extends TreeFolder>(
  nodes: readonly FolderNode<T>[],
): FolderNode<T>[] {
  return nodes.flatMap((node) => [node, ...flattenFolderTree(node.children)]);
}

/** The Folder and the Folders it is inside, outermost first. */
export function folderChain<T extends TreeFolder>(folders: readonly T[], id: string | null): T[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const chain: T[] = [];
  const seen = new Set<string>();
  let at = id === null ? undefined : byId.get(id);
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    chain.unshift(at);
    at = at.parentId === null ? undefined : byId.get(at.parentId);
  }
  return chain;
}

/** A Folder's names, outermost first and its own last: "Thesis › Chapter 2". */
export function folderPath(folders: readonly TreeFolder[], id: string | null): string[] {
  return folderChain(folders, id).map((folder) => folder.name);
}

/** "Thesis › Chapter 2", as a Folder named outside its tree shows its place. */
export function folderPathLabel(folders: readonly TreeFolder[], id: string | null): string {
  return folderPath(folders, id).join(" › ");
}

/** The Folder's id and every sub-Folder's id inside it. */
export function folderSubtreeIds(folders: readonly TreeFolder[], id: string): string[] {
  const byParent = new Map<string, string[]>();
  for (const folder of folders) {
    if (folder.parentId === null) continue;
    const list = byParent.get(folder.parentId);
    if (list) list.push(folder.id);
    else byParent.set(folder.parentId, [folder.id]);
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    ids.push(current);
    const children = byParent.get(current);
    if (children) stack.push(...children);
  }
  return ids;
}

/** Whether this Folder is that Folder, or one inside it. */
export function isInsideFolder(
  folders: readonly TreeFolder[],
  id: string,
  ancestorId: string,
): boolean {
  return folderChain(folders, id).some((folder) => folder.id === ancestorId);
}

/**
 * The Folder keeping its work inside it that this Folder is inside, or is: the nearest one, as
 * the core reads them, so a wall inside a wall is the inner wall's (#1934, #246); null outside
 * every wall.
 */
export function folderWallOf<T extends TreeFolder & { keepInside?: boolean }>(
  folders: readonly T[],
  id: string,
): string | null {
  return folderChain(folders, id).findLast((folder) => folder.keepInside === true)?.id ?? null;
}

/** The Folder a Document is placed in, as the core places it: a deleted Folder doesn't count. */
export function placedIn(
  library: {
    assignments: readonly Pick<DocumentGroupAssignment, "documentId" | "groupId">[];
    groups: readonly { id: string }[];
  } | null,
  documentId: string,
): string | null {
  const groupId = library?.assignments.find((each) => each.documentId === documentId)?.groupId;
  return groupId && library?.groups.some((group) => group.id === groupId) ? groupId : null;
}
