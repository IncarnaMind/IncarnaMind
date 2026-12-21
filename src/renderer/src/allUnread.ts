import type { Document, LibraryGroup, SearchScope, UnreadFile } from "../../core/api";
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
  documents: readonly Pick<Document, "id" | "meetingMindId">[] = [],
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
  const documentIds: string[] = [];
  if (folderIds.has(NO_FOLDER_FILTER)) {
    const unfiledMeetings = new Set<string>();
    for (const item of items) {
      if (!isUnfiled(item)) continue;
      if (item.ref.kind === "document") documentIds.push(item.ref.id);
      else if (item.ref.kind === "mind" && item.kind === "meeting")
        unfiledMeetings.add(item.ref.id);
    }
    if (unfiledMeetings.size > 0) {
      for (const doc of documents) {
        if (doc.meetingMindId !== null && unfiledMeetings.has(doc.meetingMindId)) {
          documentIds.push(doc.id);
        }
      }
    }
  }
  if (scopedFolders.size === 0 && documentIds.length === 0) return "none";
  return { folderIds: [...scopedFolders], tagIds: [], documentIds };
}

/**
 * Keeps only the unreadable files matching the current `All` view filters: Documents match the
 * already-filtered `shown` list (including a shown Meeting's Transcript), and unsupported files on
 * disk match search, filter, and kind.
 */
export function filterUnreadFiles(
  unread: readonly UnreadFile[],
  {
    shown,
    documents = [],
    batchIds,
    filter,
    folderIds,
    kinds,
    search,
  }: {
    shown: readonly AllItem[];
    documents?: readonly Pick<Document, "id" | "meetingMindId">[];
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
  const shownMeetings = new Set(
    shown.flatMap((item) =>
      item.ref.kind === "mind" && item.kind === "meeting" ? [item.ref.id] : [],
    ),
  );
  const meetingOfDocument = new Map(
    documents.flatMap((doc) => (doc.meetingMindId !== null ? [[doc.id, doc.meetingMindId]] : [])),
  );
  const words = queryWords(search);
  const onlyUnfiled = folderIds.size === 1 && folderIds.has(NO_FOLDER_FILTER);
  const allowsUnsupported =
    batchIds === null &&
    (filter === "all" || filter === "added") &&
    kinds.size === 0 &&
    !onlyUnfiled;
  return unread.filter((file) => {
    if (file.documentId !== null) {
      if (shownDocuments.has(file.documentId)) return true;
      const meetingMindId = meetingOfDocument.get(file.documentId);
      return meetingMindId !== undefined && shownMeetings.has(meetingMindId);
    }
    if (!allowsUnsupported) return false;
    return words.length === 0 || matchName(words, file.name) !== null;
  });
}
