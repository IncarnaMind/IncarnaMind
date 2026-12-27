import { type DeletedAgainRef, RECENTLY_DELETED_DAYS } from "../api";
import { InvalidInputError, isRecord, TranslatableError } from "../errors";
import { forgetGonePlaces } from "../forgetPurged";
import { parseFolderChoice, parseIds } from "../minds";
import { DELETE_AGAIN_MARGIN_MS, parseDeletedAgain } from "./helpers";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiLibrary(
  ctx: Stage36,
): Pick<
  Core,
  | "listFolders"
  | "getLibrary"
  | "createLibraryGroup"
  | "createBoundFolder"
  | "unbindFolder"
  | "rebindFolder"
  | "updateLibraryGroup"
  | "moveLibraryGroups"
  | "deleteLibraryGroup"
  | "addLibraryStarterGroups"
  | "assignDocumentGroup"
  | "restoreAssignment"
  | "restore"
  | "deleteAgain"
  | "listDeleted"
  | "deletePermanently"
  | "libraryDamage"
  | "libraryDamageFound"
  | "moveToFolder"
  | "listTags"
> {
  const {
    adapters,
    bindFolderOnDisk,
    canvases,
    checks,
    closingWork,
    conversations,
    conversationsChanged,
    db,
    documentLive,
    documents,
    events,
    folders,
    keptDecks,
    late,
    library,
    libraryCopies,
    lifetime,
    mayFileWithin,
    meetings,
    minds,
    mindsChanged,
    now,
    ownAiConversations,
    rebindFolder,
    recentlyDeleted,
    removeCanvas,
    removeConversation,
    removeDocuments,
    removeFolder,
    removeMind,
    removeTag,
    sources,
    tags,
    transcripts,
    unbindFolder,
    walledDocument,
    walledFolder,
    webPages,
    wordImports,
  } = ctx;
  return {
    listFolders: async () => folders.list(),
    getLibrary: async () => library.snapshot(),
    createLibraryGroup: async (input) => library.create(input),
    createBoundFolder: async (folderId) => bindFolderOnDisk(folderId, null),
    unbindFolder: async (groupId, filed) => unbindFolder(groupId, filed),
    rebindFolder: async (unbound) => rebindFolder(unbound),
    updateLibraryGroup: async (id, input) => library.update(id, input),
    moveLibraryGroups: async (moves) => library.moveGroups(moves),
    deleteLibraryGroup: async (id) => removeFolder(id),
    addLibraryStarterGroups: async (keys) => library.addStarters(keys),
    assignDocumentGroup: async (id, groupId) => library.assign(id, groupId),
    restoreAssignment: async (id, before, after) => library.restoreAssignment(id, before, after),
    restore: async (refs, options) => recentlyDeleted.restore(refs, options),
    deleteAgain: async (refs) => {
      const items = parseDeletedAgain(refs);
      const current = now();
      const nowMs = Date.parse(current);
      const earliest = nowMs - RECENTLY_DELETED_DAYS * 24 * 60 * 60 * 1000;
      // A time outside Recently deleted's 30 days, or with less than a day of them left, would
      // list it expired or purge it at once: deleting it again at `current` keeps it restorable
      // and its Redo possible (#2238, #2274).
      const atOf = (item: DeletedAgainRef) => {
        const time = Date.parse(item.deletedAt);
        return time >= earliest + DELETE_AGAIN_MARGIN_MS && time <= nowMs
          ? item.deletedAt
          : current;
      };
      // Documents go back together, as their deletion did (#1349), before what came after them.
      const byTime = new Map<string, string[]>();
      for (const item of items) {
        if (item.kind !== "document") continue;
        const at = atOf(item);
        byTime.set(at, [...(byTime.get(at) ?? []), item.id]);
      }
      for (const [at, ids] of byTime) removeDocuments(ids, at);
      const deletedMindIds: string[] = [];
      for (const item of items) {
        const at = atOf(item);
        if (item.kind === "mind") {
          removeMind(item.id, at, false);
          deletedMindIds.push(item.id);
        } else if (item.kind === "conversation") removeConversation(item.id, at);
        else if (item.kind === "folder") removeFolder(item.id, at);
        else if (item.kind === "tag") removeTag(item.id, at);
        else if (item.kind === "canvas") removeCanvas(item.id, at);
      }
      if (deletedMindIds.length > 0) await late.clearMindsFiles?.(deletedMindIds);
    },
    libraryDamage: async () => libraryCopies.damage(),
    libraryDamageFound: () => libraryCopies.found(),
    listDeleted: async () => recentlyDeleted.list(),
    deletePermanently: async (refs) => {
      const purged = recentlyDeleted.deletePermanently(refs);
      libraryCopies.deletedForGood();
      const notRemoved = meetings.dropPurged();
      const removals: (Promise<unknown> | undefined)[] = [
        webPages.dropPurged(),
        sources.dropPurged(),
        wordImports.dropPurged(),
        documents.dropPurged(),
        canvases.dropPurged(),
        ownAiConversations.dropPurged(),
        ...purged.map((mindId) => adapters.requestTraces?.remove(mindId)),
      ];
      for (const removal of removals) {
        if (removal) closingWork.track(removal);
      }
      await Promise.all(removals);
      await closingWork.track(keptDecks.dropGone(documentLive, undefined, lifetime.signal));
      if (!lifetime.signal.aborted) {
        transcripts?.dropPurged();
        forgetGonePlaces(db, now());
      }
      // Said for these Notes only: one left from an earlier delete is retried, quietly, as at start.
      if (notRemoved.some((mindId) => purged.includes(mindId))) {
        throw new TranslatableError({ key: "error.meeting.purgeFailed" });
      }
    },
    moveToFolder: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError("moveToFolder expects an object.");
      const folderId = parseFolderChoice(input.folderId);
      const mindIds = parseIds(input.mindIds, "The Notes to move");
      const documentIds = parseIds(input.documentIds, "The Documents to move");
      const conversationIds = parseIds(input.conversationIds, "The conversations to move");
      const wall = input.wall;
      if (wall !== undefined && wall !== null && typeof wall !== "string") {
        throw new InvalidInputError({ key: "error.folder.wall" });
      }
      // All or none: every one is checked before anything moves.
      if (folderId !== null) library.folder(folderId);
      for (const id of mindIds) minds.get(id);
      for (const id of conversationIds) conversations.get(id);
      // The assistant's move judges the walls again here, when it moves (#2250): the one door.
      if (wall !== undefined) {
        const side = typeof wall === "string" ? wall : null;
        const live = new Set(documents.getMany(documentIds).map((doc) => doc.id));
        const walls = ctx.wall.walledByDocument();
        const crossing =
          documentIds.some(
            (id) =>
              !mayFileWithin(
                side,
                folderId,
                live.has(id) ? (walls[id]?.wallId ?? null) : walledDocument(id),
              ),
          ) || mindIds.some((id) => !mayFileWithin(side, folderId, walledFolder(id)));
        if (crossing) throw new InvalidInputError({ key: "error.folder.wallMove" });
      }
      const move = db.transaction(() => ({
        folderId,
        minds: minds.move(mindIds, folderId),
        documents: library.move(documentIds, folderId),
        conversations: conversations.move(conversationIds, folderId),
      }));
      // Said once it is saved, so a move that rolled back says nothing.
      const joined = move.minds.filter((item) => item.from !== folderId);
      if (joined.length > 0) {
        mindsChanged();
        const movedMindIds = new Set(joined.map((item) => item.id));
        if (documents.rows().some((each) => movedMindIds.has(each.meetingMindId ?? ""))) {
          events.emit("library.changed", null);
        }
      }
      if (folderId !== null) {
        // A Note or a Document that joined a Folder changes what its other Notes are checked
        // against; a Document leaving one cannot add a contradiction, so it starts nothing.
        for (const item of joined) checks.mindJoinedFolder(item.id);
        if (move.documents.some((item) => item.from !== folderId)) {
          checks.folderContentsChanged(folderId);
        }
      }
      if (move.conversations.some((item) => item.from !== folderId)) conversationsChanged();
      library.moved(move.documents.map((item) => item.id));
      return move;
    },
    listTags: async () => tags.list(),
  };
}
