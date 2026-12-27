import { basename, isAbsolute, relative, sep } from "node:path";
import { sameName } from "../../shared/names";
import { silentLogger } from "../activityLog";
import {
  type BoundFolderChange,
  type LinkedFolder,
  type MergedFolder,
  NOT_IN_A_FOLDER_ID,
  type UnboundFolder,
} from "../api";
import { wallWritingFor } from "../checkRecord/wallWording";
import { NotFoundError } from "../errors";
import { folderIdFor } from "../folders";
import { createLibrary } from "../library";
import { createMindSources } from "../mindSources";
import {
  BIND_TRIES,
  LINKED_FOLDERS_TO_BIND,
  parseFoldersToBind,
  parseUnboundFolder,
  refiledByFolder,
} from "./helpers";
import type { Stage15 } from "./setupDecisions";

export function setupLibrary(ctx: Stage15) {
  const {
    adapters,
    announcedOwnWalls,
    batches,
    bind,
    content,
    dataDir,
    db,
    documents,
    events,
    folders,
    givenMindName,
    minds,
    now,
    removeDocuments,
    settings,
    syncOwnDocumentWalls,
    wall,
  } = ctx;
  const library = createLibrary({
    db,
    now,
    settings,
    changed: () => {
      events.emit("library.changed", null);
      batches.libraryChanged();
    },
    assigned: (assignments) => {
      events.emit("library.assignments", assignments);
      batches.changed(assignments.map((each) => each.documentId));
    },
    documentWalls: () => wall.walledByDocument(),
  });
  bind({ library });
  /** The Folder a Linked folder's file is filed in as it arrives (ADR-0030); null for none. */
  const boundFolderAt = (path: string) => library.boundTo(documents.foldersAbove(path));
  /**
   * Files a Linked folder's Document in its bound Folder, as the User's, unless it has a filing.
   * Returns the change, null for none.
   */
  const fileInBoundFolder = (documentId: string) => {
    const [document] = documents.getMany([documentId]);
    if (!document?.linkedFolderId || library.hasFiling(documentId)) return null;
    const groupId = boundFolderAt(document.path);
    return groupId === null ? null : library.file(documentId, groupId);
  };
  bind({ fileInBoundFolder });
  /**
   * Files each Document under these folders on disk that has no filing of its own in the Project
   * nearest above it, as binding does (ADR-0030). Returns the changes, for Undo.
   */
  const fileUnder = (folderIds: readonly string[]) =>
    documents.list({}).flatMap((document) => {
      const above = document.linkedFolderId ? documents.foldersAbove(document.path) : [];
      if (!above.some((id) => folderIds.includes(id))) return [];
      const change = fileInBoundFolder(document.id);
      return change ? [change] : [];
    });
  /**
   * Makes a Folder bound to a folder on disk, named after it, inside `parentId` (#3613): a Linked
   * folder's own Folder, known before a scan has made its row, or one inside it. One already bound
   * to it is returned as it is, filing nothing.
   */
  const bindFolderOnDisk = (folderId: string, parentId: string | null) => {
    const linked = documents.linkedFolders.list().find((each) => each.folderId === folderId);
    const folder = linked
      ? { id: folderId, name: basename(linked.path) || linked.path }
      : folders.get(folderId);
    const already = library.folders().find((each) => each.id === library.boundTo([folder.id]));
    if (already) return { folder: already, filed: [] };
    const name = (folder.name.trim() || linked?.path || folder.id).slice(0, 100).trim();
    const made = library.create(
      { name: freeFolderName(name, parentId), description: "", parentId },
      true,
    );
    return { folder: library.bind(made.id, folder.id), filed: fileUnder([folder.id]) };
  };
  /** The name, or the first of "name 2", "name 3"… that no other Folder beside it has. */
  const freeFolderName = (name: string, parentId: string | null, self?: string) => {
    const beside = library
      .folders()
      .filter((each) => each.parentId === parentId && each.id !== self);
    const taken = (candidate: string) => beside.some((each) => sameName(each.name, candidate));
    let free = name;
    for (let n = 2; taken(free); n += 1) free = `${name.slice(0, 96)} ${n}`;
    return free;
  };
  /** Whether a Document is in this folder on disk: a Linked folder's own Folder or one inside it. */
  const inFolderOnDisk = (documentId: string, folderId: string) => {
    const [document] = documents.getMany([documentId]);
    return !!document?.linkedFolderId && documents.foldersAbove(document.path).includes(folderId);
  };
  /** See `CoreApi.unbindFolder`. */
  const unbindFolder = (groupId: string, filed: unknown): UnboundFolder => {
    const { boundFolderId } = library.folder(groupId);
    return db.transaction(() => {
      const back =
        boundFolderId === null
          ? []
          : library.unfileBound(groupId, filed, (id) => inFolderOnDisk(id, boundFolderId));
      if (boundFolderId !== null) library.unbind(groupId);
      const removed = library.isEmpty(groupId);
      if (removed) library.removeQuietly(groupId);
      // Each has no filing of its own again, so a Folder bound further up takes it (ADR-0030).
      const refiled = back.flatMap((id) => fileInBoundFolder(id) ?? []);
      return { groupId, boundFolderId, removed, refiled };
    });
  };
  /** Brings back a Folder taken away quietly, under a free name, unless it was purged since. */
  const restoreRemoved = (groupId: string, into?: string): boolean => {
    if (!library.restoreQuietly(groupId)) return false;
    // A Folder made beside it since may have its name: it takes the next free one.
    const back = library.folder(groupId);
    const inside = into ?? back.parentId;
    const parentId = library.folders().some((each) => each.id === inside) ? inside : null;
    const name = freeFolderName(back.name, parentId, back.id);
    if (name !== back.name || parentId !== back.parentId)
      library.update(back.id, { ...back, name, parentId });
    return true;
  };
  /** Its Folders are there and bound again, as when it was unlinked; its own is in `dropped` if it was dropped on one. */
  const bindLinkedAgain = (linked: LinkedFolder, dropped: string | null) => {
    for (const each of library.bindLinkedAgain(linked.id, linked.folderId)) {
      restoreRemoved(each.id, each.own && dropped !== null ? dropped : undefined);
    }
  };
  /** See `CoreApi.rebindFolder`. */
  const rebindFolder = (input: unknown): BoundFolderChange => {
    const unbound = parseUnboundFolder(input);
    return db.transaction(() => {
      if (unbound.removed && !restoreRemoved(unbound.groupId)) {
        // Purged since: binding makes a Folder again, as linking does.
        if (unbound.boundFolderId === null)
          throw new NotFoundError({ key: "error.folder.notFound" });
        return bindFolderOnDisk(unbound.boundFolderId, null);
      }
      if (unbound.boundFolderId === null) {
        return { folder: library.folder(unbound.groupId), filed: [] };
      }
      const folder = library.bind(unbound.groupId, unbound.boundFolderId);
      // What a Folder further up took when this one let go goes back to no filing, for this one.
      const live = new Set(library.folders().map((each) => each.id));
      for (const [to, ids] of refiledByFolder(unbound.refiled)) {
        if (live.has(to)) library.unfileBound(to, unbound.refiled, (id) => ids.includes(id));
      }
      return { folder, filed: fileUnder([unbound.boundFolderId]) };
    });
  };
  /**
   * Binds the Folders of the Linked folders a link around them merged to the same folders inside
   * the new one (#3613), whose ids are its own, and says where each was.
   */
  const rebindMerged = (
    before: readonly LinkedFolder[],
    bindings: ReadonlyMap<string, readonly { id: string; relativePath: string }[]>,
    linked: LinkedFolder,
  ): MergedFolder[] => {
    const live = new Set(documents.linkedFolders.list().map((each) => each.id));
    return before.flatMap((inner) => {
      const inside = relative(linked.path, inner.path);
      if (live.has(inner.id) || inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
        return [];
      }
      const base = inside.split(sep).join("/");
      // Its own Folder and any bound to a folder inside it, as each was before the merge.
      return (bindings.get(inner.id) ?? []).map(({ id, relativePath }) => {
        const { parentId } = library.folder(id);
        library.bind(id, folderIdFor(linked.id, relativePath ? `${base}/${relativePath}` : base));
        return { path: inner.path, groupId: id, parentId };
      });
    });
  };
  /**
   * Binds the folders linked before that migration 162 chose, as linking binds one now, so each
   * Document is filed as the bind files it (#3613). A connection that read Not in a Folder, where
   * their files were, is given their new Folders, so it reads them still. Tidying up after an
   * upgrade never stops a start: a folder that fails is logged and tried again at the next start,
   * up to `BIND_TRIES` starts, and meanwhile shows as one whose filing as one Folder is off.
   */
  const bindFoldersLinkedBefore = () => {
    const log = adapters.log ?? silentLogger;
    const failure = (error: unknown) => ({
      error: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
    });
    try {
      const toBind = parseFoldersToBind(settings.readDeviceValue(LINKED_FOLDERS_TO_BIND));
      if (!toBind) return;
      const tries = toBind.tries + 1;
      const failed: string[] = [];
      for (const linked of documents.linkedFolders.list()) {
        if (!toBind.linkedFolderIds.includes(linked.id)) continue;
        try {
          db.transaction(() => {
            if (library.boundTo([linked.folderId]) !== null) return;
            const made = bindFolderOnDisk(linked.folderId, null).folder.id;
            db.run(
              `UPDATE agent_pairings SET
                 folder_ids = (SELECT json_group_array(value) FROM (
                   SELECT value FROM json_each(agent_pairings.folder_ids) UNION ALL SELECT ?)),
                 updated_at = ?
               WHERE deleted_at IS NULL AND json_valid(folder_ids)
                 AND EXISTS (SELECT 1 FROM json_each(agent_pairings.folder_ids) WHERE value = ?)`,
              [made, now(), NOT_IN_A_FOLDER_ID],
            );
          });
        } catch (error) {
          failed.push(linked.id);
          log.error("linkedFolder.bind.failed", {
            linkedFolderId: linked.id,
            tries,
            ...failure(error),
          });
        }
      }
      if (failed.length > 0 && tries < BIND_TRIES) {
        settings.writeDeviceValue(LINKED_FOLDERS_TO_BIND, { linkedFolderIds: failed, tries });
      } else settings.deleteDeviceValue(LINKED_FOLDERS_TO_BIND);
    } catch (error) {
      log.error("linkedFolder.bind.failed", failure(error));
    }
  };
  /** Puts each merged Folder that was at the top level inside the new Folder, as on disk. */
  const nestMerged = (merged: readonly MergedFolder[], outerId: string) => {
    for (const each of merged) {
      if (each.parentId !== null) continue;
      try {
        library.moveGroups([{ id: each.groupId, parentId: outerId }]);
      } catch (error) {
        // A Folder of the same name is there already: it stays where it was, still bound.
        console.error(`A merged Folder couldn't move inside the new one (${each.groupId}).`, error);
      }
    }
  };
  const mindSources = createMindSources({
    dataDir,
    now,
    language: () => settings.get().language,
    minds,
    nameOf: givenMindName,
    wallWritingFor: (mindId, t) => wallWritingFor(mindId, wall, documents.names(), t),
    content,
    documents,
    assign: (documentId, folderId) => library.assign(documentId, folderId),
    removeDocument: (documentId) => removeDocuments([documentId]),
  });
  for (const [id, entry] of Object.entries(wall.walledByDocument())) {
    announcedOwnWalls.set(id, entry.wallId);
  }
  bind({
    libraryDocumentChanged: (document) => {
      if (
        document.ownFile !== null ||
        document.meetingMindId !== null ||
        announcedOwnWalls.has(document.id)
      ) {
        syncOwnDocumentWalls([document.id]);
      }
    },
  });
  return {
    bindFolderOnDisk,
    bindFoldersLinkedBefore,
    boundFolderAt,
    fileInBoundFolder,
    fileUnder,
    library,
    mindSources,
    bindLinkedAgain,
    nestMerged,
    rebindFolder,
    rebindMerged,
    restoreRemoved,
    unbindFolder,
  };
}

export type Stage16 = Stage15 & ReturnType<typeof setupLibrary>;
