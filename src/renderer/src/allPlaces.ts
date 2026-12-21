import type { Folder, LibraryGroup } from "../../core/api";

/*
 * A Linked folder's subfolders in All (#4169): not Folders of the sidebar's, but where each of its
 * files is, offered in Filter and sort under their Linked folder.
 */

/** A Folder offered in Filter and sort; a Linked folder's subfolder is one `depth` below it. */
export interface FilterFolder {
  id: string;
  name: string;
  boundFolderId: string | null;
  depth: number;
}

/** Each listed Folder, a Linked folder followed by its subfolders that hold something listed. */
export function withSubfolders(
  folders: readonly Pick<LibraryGroup, "id" | "name" | "boundFolderId">[],
  disk: readonly Pick<Folder, "id" | "name" | "parentId">[],
  used: ReadonlySet<string>,
  language: string,
): FilterFolder[] {
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
  const children = new Map<string, Pick<Folder, "id" | "name" | "parentId">[]>();
  for (const folder of disk) {
    if (folder.parentId === null) continue;
    children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder]);
  }
  const holds = (id: string): boolean =>
    used.has(id) || (children.get(id) ?? []).some((child) => holds(child.id));
  const rows: FilterFolder[] = [];
  const under = (id: string, depth: number) => {
    const inside = (children.get(id) ?? [])
      .filter((child) => holds(child.id))
      .sort((a, b) => collator.compare(a.name, b.name));
    for (const child of inside) {
      rows.push({ id: child.id, name: child.name, boundFolderId: null, depth });
      under(child.id, depth + 1);
    }
  };
  for (const folder of folders) {
    rows.push({ ...folder, depth: 0 });
    if (folder.boundFolderId) under(folder.boundFolderId, 1);
  }
  return rows;
}
