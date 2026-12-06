import type { Canvas, Document, LibraryGroup, LinkedFolder, Mind } from "../../core/api";
import { isStarterFolder } from "./allItems";

/** A row of the sidebar's Folders: an own Folder, a Linked folder's Folder, or a Linked folder filed as none. */
export interface SidebarFolder {
  kind: "folder" | "linkedFolder";
  id: string;
  name: string;
  /** A Linked folder's place on disk; null for an own Folder. */
  path: string | null;
}

export interface Sources {
  groups: readonly LibraryGroup[];
  unbound: readonly { linked: Pick<LinkedFolder, "id" | "createdAt" | "path">; name: string }[];
  linkedFolders: readonly Pick<LinkedFolder, "folderId" | "path">[];
  minds: readonly Pick<Mind, "id" | "folderId" | "updatedAt">[];
  canvases?: readonly Pick<Canvas, "id" | "folderId" | "updatedAt">[];
  documents: readonly Pick<Document, "id" | "linkedFolderId">[];
  assignments: readonly { documentId: string; groupId: string | null }[];
  opened: ReadonlyMap<string, string>;
}

const later = (a: string | undefined, b: string) => (a !== undefined && a > b ? a : b);

/**
 * The sidebar's Folders (#4169): one flat level, the top-level Folders and the Linked folders
 * filed as none, the one used last first: a Folder is used when it changes or something in it,
 * at any depth, is opened or changed. Starter Folders left empty aren't listed.
 */
export function sidebarFolders({
  groups,
  unbound,
  linkedFolders,
  minds,
  canvases = [],
  documents,
  assignments,
  opened,
}: Sources): SidebarFolder[] {
  const parentOf = new Map(groups.map((group) => [group.id, group.parentId]));
  const topOf = (id: string): string => {
    let at = id;
    for (let parent = parentOf.get(at); parent; parent = parentOf.get(at)) at = parent;
    return at;
  };
  const used = new Map<string, string>();
  const bump = (id: string, at: string) => used.set(id, later(used.get(id), at));
  const holding = new Set<string>();
  for (const group of groups) bump(topOf(group.id), group.updatedAt);
  for (const mind of minds) {
    if (mind.folderId === null) continue;
    const top = topOf(mind.folderId);
    holding.add(top);
    bump(top, later(opened.get(`mind:${mind.id}`), mind.updatedAt));
  }
  for (const canvas of canvases) {
    if (canvas.folderId === null) continue;
    const top = topOf(canvas.folderId);
    holding.add(top);
    bump(top, later(opened.get(`canvas:${canvas.id}`), canvas.updatedAt));
  }
  for (const { documentId, groupId } of assignments) {
    if (groupId === null) continue;
    const top = topOf(groupId);
    holding.add(top);
    const at = opened.get(`document:${documentId}`);
    if (at) bump(top, at);
  }
  const unboundIds = new Set(unbound.map((each) => each.linked.id));
  for (const { linked } of unbound) bump(linked.id, linked.createdAt);
  for (const document of documents) {
    const at = opened.get(`document:${document.id}`);
    if (at && document.linkedFolderId && unboundIds.has(document.linkedFolderId)) {
      bump(document.linkedFolderId, at);
    }
  }
  const rows: SidebarFolder[] = [
    ...groups
      .filter((group) => group.parentId === null)
      .filter((group) => holding.has(group.id) || !isStarterFolder(group))
      .map((group) => ({
        kind: "folder" as const,
        id: group.id,
        name: group.name,
        path: linkedFolders.find((each) => each.folderId === group.boundFolderId)?.path ?? null,
      })),
    ...unbound.map(({ linked, name }) => ({
      kind: "linkedFolder" as const,
      id: linked.id,
      name,
      path: linked.path,
    })),
  ];
  return rows.sort(
    (a, b) =>
      (used.get(b.id) ?? "").localeCompare(used.get(a.id) ?? "") || a.name.localeCompare(b.name),
  );
}
