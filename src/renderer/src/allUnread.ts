import type { LibraryGroup, SearchScope, UnreadFile } from "../../core/api";
import { type AllItem, isUnfiled, NO_FOLDER_FILTER } from "./allItems";
import type { UnboundLinked } from "./allLinked";
import { matchName, queryWords } from "./matcher";

export type UnreadScope = SearchScope | null | "none";

/**
 * The Search scope `AllPage` asks `core.listUnreadFiles` for so a Folder's page counts only its
 * own unreadable files (#4853). Returns `"none"` when the chosen filter can hold no unreadable file.
 */
export function allUnreadScope(
  folderIds: ReadonlySet<string>,
  within: ReadonlySet<string>,
  groups: readonly Pick<LibraryGroup, "id" | "boundFolderId">[],
  unbound: readonly Pick<UnboundLinked, "linked">[],
  items: readonly AllItem[],
): UnreadScope {
  if (folderIds.size === 0) return null;
  const boundByGroup = new Map(
    groups.flatMap((group) => (group.boundFolderId ? [[group.id, group.boundFolderId]] : [])),
  );
  const diskByLinked = new Map(unbound.map(({ linked }) => [linked.id, linked.folderId]));
  const scopedFolders = new Set<string>();
  for (const id of within) {
    if (id === NO_FOLDER_FILTER) continue;
    scopedFolders.add(id);
    const bound = boundByGroup.get(id);
    if (bound) scopedFolders.add(bound);
    const linkedDisk = diskByLinked.get(id);
    if (linkedDisk) scopedFolders.add(linkedDisk);
  }
  const documentIds = folderIds.has(NO_FOLDER_FILTER)
    ? items
        .filter((item) => item.ref.kind === "document" && isUnfiled(item))
        .map((item) => item.ref.id)
    : [];
  if (scopedFolders.size === 0 && documentIds.length === 0) return "none";
  return { folderIds: [...scopedFolders], tagIds: [], documentIds };
}

/**
 * Keeps only the unreadable files matching the current `All` view filters: Documents match the
 * already-filtered `shown` list, and unsupported files on disk match search, filter, and kind.
 */
export function filterUnreadFiles(
  unread: readonly UnreadFile[],
  {
    shown,
    batchIds,
    filter,
    folderIds,
    kinds,
    search,
  }: {
    shown: readonly AllItem[];
    batchIds: ReadonlySet<string> | null;
    filter: "all" | "added" | "ai" | "meetings";
    folderIds: ReadonlySet<string>;
    kinds: ReadonlySet<string>;
    search: string;
  },
): UnreadFile[] {
  const shownDocuments = new Set(
    shown.flatMap((item) => (item.ref.kind === "document" ? [item.ref.id] : [])),
  );
  const words = queryWords(search);
  const onlyUnfiled = folderIds.size === 1 && folderIds.has(NO_FOLDER_FILTER);
  const allowsUnsupported =
    batchIds === null &&
    (filter === "all" || filter === "added") &&
    kinds.size === 0 &&
    !onlyUnfiled;
  return unread.filter((file) => {
    if (file.documentId !== null) return shownDocuments.has(file.documentId);
    if (!allowsUnsupported) return false;
    return words.length === 0 || matchName(words, file.name) !== null;
  });
}
