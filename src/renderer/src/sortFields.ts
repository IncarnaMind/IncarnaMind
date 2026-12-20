import type { SortFields } from "./sort";

/** A Folder, in-app or on disk, or a Linked folder's own. */
export const folderFields = (folder: {
  name: string;
  createdAt: string;
  updatedAt: string;
}): SortFields => ({
  name: folder.name,
  kind: "",
  added: folder.createdAt,
  modified: folder.updatedAt,
});
