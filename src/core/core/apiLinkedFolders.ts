import type { AddedLinkedFolder, LinkedFolder } from "../api";
import { isRecord } from "../errors";
import { parseSearchScope } from "../scope";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiLinkedFolders(
  ctx: Stage36,
): Pick<
  Core,
  | "previewLinkedFolder"
  | "addLinkedFolder"
  | "listLinkedFolders"
  | "listUnreadFiles"
  | "locateLinkedFolder"
  | "confirmLinkedFolderEmpty"
  | "removeLinkedFolder"
  | "listKeptCitationTexts"
  | "updateReference"
  | "restoreReference"
  | "confirmReference"
  | "lookUpReference"
  | "checkReferences"
  | "stopReferenceCheck"
  | "listSourceProviders"
  | "setSourceProviderKey"
  | "findSources"
  | "addFoundSource"
  | "importReferences"
  | "undoReferenceImport"
  | "addImportedReferenceFiles"
  | "listUnmatchedReferences"
  | "addReferenceFile"
  | "getExamples"
  | "isExampleDocument"
  | "offerExamples"
  | "firstRunSetup"
  | "saveFirstRunProgress"
  | "finishFirstRunSetup"
  | "sendWorkPicked"
  | "createExamples"
  | "removeExamples"
  | "restoreExamples"
  | "setLinkedFolderLayout"
  | "setLinkedFolderPaused"
  | "downloadOnlineOnlyFiles"
> {
  const {
    batches,
    bindLinkedAgain,
    bindFolderOnDisk,
    documents,
    examples,
    fileUnder,
    firstRun,
    late,
    library,
    minds,
    nestMerged,
    rebindMerged,
    referenceChecks,
    referenceImport,
    references,
    restoreRemoved,
    sources,
    unlinkFolder,
    unreadFor,
    usageData,
  } = ctx;
  return {
    previewLinkedFolder: (path) => documents.linkedFolders.preview(path),
    addLinkedFolder: async (path, options) => {
      const dropped = library.target(options);
      const rebind =
        isRecord(options) && typeof options.rebind === "string" ? options.rebind : null;
      const before = documents.linkedFolders.list();
      const bindings = new Map(
        before.map((each) => [each.id, library.boundToLinkedFolder(each.id, each.folderId)]),
      );
      // Linking makes its Folder at once, inside the one it was dropped on (#3613).
      const bind = (linked: LinkedFolder): Pick<AddedLinkedFolder, "bound" | "merged"> => {
        bindLinkedAgain(linked, dropped);
        const regrouped = rebindMerged(before, bindings, linked);
        // Undo of an unlink links it again into the Folder it had, as it was.
        const kept =
          rebind !== null &&
          (library.folders().some((each) => each.id === rebind) || restoreRemoved(rebind));
        const made = kept
          ? {
              folder: library.bind(rebind, linked.folderId),
              filed: fileUnder([linked.folderId]),
            }
          : bindFolderOnDisk(
              linked.folderId,
              // The Folder it was dropped on, deleted while the folder was linked: at the top level.
              dropped !== null && library.folders().some((each) => each.id === dropped)
                ? dropped
                : null,
            );
        nestMerged(regrouped, made.folder.id);
        return { bound: made, merged: regrouped };
      };
      let folders: ReturnType<typeof bind> = { bound: null, merged: [] };
      const linked = await documents.linkedFolders.add(path, false, (added) => {
        folders = bind(added);
      });
      const known = folders.bound === null;
      // Its first scan only starts adding Documents once this has returned. They are filed as they
      // are found, in the Folder bound to them then (ADR-0030), never by the batch (#3613).
      const batchId = batches.begin(known ? dropped : null);
      // A folder inside one already linked adds nothing: its scans aren't this batch.
      if (known) batches.done(batchId);
      else batches.linking(batchId, linked);
      usageData.record({ event: "folder_linked", fields: {} });
      return { ...linked, batchId, ...folders };
    },
    listLinkedFolders: async () => documents.linkedFolders.list(),
    listUnreadFiles: async (scope) => unreadFor({ kind: "all", scope: parseSearchScope(scope) }),
    locateLinkedFolder: (linkedFolderId, path) =>
      documents.linkedFolders.locate(linkedFolderId, path),
    confirmLinkedFolderEmpty: async (linkedFolderId) =>
      documents.linkedFolders.reallyEmpty(linkedFolderId),
    removeLinkedFolder: async (linkedFolderId, options) =>
      unlinkFolder(linkedFolderId, options?.keep),
    listKeptCitationTexts: async () => documents.keptCitationTexts(),
    updateReference: async (documentId, patch) => references.update(documentId, patch),
    restoreReference: async (documentId, before, fields) =>
      references.restore(documentId, before, fields),
    confirmReference: async (documentId) => references.confirm(documentId),
    lookUpReference: (documentId) => references.lookUp(documentId),
    checkReferences: (mindId, options) =>
      referenceChecks.check(mindId, isRecord(options) && options.again === true),
    stopReferenceCheck: async (mindId) => referenceChecks.stop(mindId),
    listSourceProviders: () => sources.list(),
    setSourceProviderKey: (providerId, key) => sources.setKey(providerId, key),
    findSources: (input) => sources.search(input),
    addFoundSource: (input) => sources.add(input),
    importReferences: (path) => referenceImport.run(path),
    undoReferenceImport: async (importId) => {
      referenceImport.undo(importId);
    },
    addImportedReferenceFiles: (importId) => referenceImport.addFiles(importId),
    listUnmatchedReferences: async () => referenceImport.unmatched(),
    addReferenceFile: (recordId, path) => referenceImport.addFile(recordId, path),
    getExamples: async (group) => examples.status(group),
    isExampleDocument: async (documentId) => late.isExampleDocument(documentId),
    offerExamples: async () => examples.offer(minds.list().length > 0),
    firstRunSetup: async () => firstRun.status(),
    saveFirstRunProgress: async (progress) => firstRun.saveProgress(progress),
    finishFirstRunSetup: (work) => firstRun.finish(work),
    sendWorkPicked: async (work) => firstRun.sendPicks(work),
    createExamples: async (group) => examples.create(group),
    removeExamples: async (group) => examples.remove(group),
    restoreExamples: async (group) => examples.restore(group),
    setLinkedFolderLayout: async (linkedFolderId, layout) =>
      documents.linkedFolders.setLayout(linkedFolderId, layout),
    setLinkedFolderPaused: async (linkedFolderId, paused) =>
      documents.linkedFolders.setPaused(linkedFolderId, paused),
    downloadOnlineOnlyFiles: async (linkedFolderId) =>
      documents.linkedFolders.downloadOnlineOnly(linkedFolderId),
  };
}
