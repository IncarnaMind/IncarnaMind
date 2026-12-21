import { locateQuote, matchingOf, recheckCitation } from "../answers/citations";
import { addCitedUnits, type CitedUnits } from "../answers/citedVersions";
import { InvalidInputError, isRecord } from "../errors";
import { createExamples } from "../examples";
import { createFirstRun } from "../firstRun";
import { createLayouts } from "../layout";
import { createLeftEmptyNotes } from "../leftEmptyNotes";
import { parseCreateMindInput } from "../minds";
import { ollamaBaseUrl } from "../providers/kinds";
import { createLocalServers } from "../providers/localServers";
import { createWordRedlines } from "../wordRedline";
import { createRedlineChecker } from "../wordRedline/checkChanges";
import type { Stage19 } from "./setupPrivacyTraffic";

export function setupStartup(ctx: Stage19) {
  const {
    adapters,
    bind,
    bindFoldersLinkedBefore,
    canvases,
    checks,
    content,
    conversations,
    dataDir,
    db,
    documents,
    eachCitingMind,
    events,
    late,
    minds,
    mindsChanged,
    now,
    recentlyDeleted,
    removeMind,
    retention,
    settings,
    settingsChanged,
    unlinkFolder,
    usageData,
  } = ctx;
  const layouts = createLayouts({
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    deleteValue: (key) => settings.deleteDeviceValue(key),
    defaultSidebar: () => {
      const { sidebarHidden, sidebarWidth } = settings.get().device;
      return { hidden: sidebarHidden, width: sidebarWidth };
    },
    mindExists: (mindId) => {
      try {
        minds.get(mindId);
        return true;
      } catch {
        return false;
      }
    },
    documentExists: (documentId) => documents.getMany([documentId]).length > 0,
    canvasExists: (canvasId) => canvases.get(canvasId) !== null,
    changed: (windowId, layout) => events.emit("layout.changed", { windowId, layout }),
    leftEmpty: () => leftEmptyNotes,
  });
  bind({ layouts });
  const parts = { db, content, minds, layouts, recentlyDeleted, removeMind, now };
  const leftEmptyNotes = createLeftEmptyNotes(parts, () => late.ownAiConversations);
  const wordRedlines = createWordRedlines({
    db,
    dataDir,
    content,
    minds,
    document: (documentId) => documents.get(documentId),
    folderOfDocument: (documentId) => ctx.library.folderOfDocument(documentId),
    readVersionText: (documentId, contentHash) =>
      documents.readVersionText({ documentId, contentHash, pageFrom: null, pageTo: null }),
    language: () => settings.get().language,
    mindsChanged,
    watchUnchanged: (mindId, opts) => leftEmptyNotes.watchUnchanged(mindId, opts),
    refreshUnchanged: (mindId) => leftEmptyNotes.refreshUnchanged(mindId),
    now,
  });
  const redlineChecker = createRedlineChecker({
    content,
    requireMind: (mindId) => void minds.get(mindId),
    mindFolder: (mindId) => minds.get(mindId).folderId,
    searchedScope: ctx.searchedScope,
    scopeDocuments: ctx.scopeDocuments,
    searchableCount: (ids) => documents.searchableCount(ids ?? undefined),
    isCloudModel: async (model) => {
      const choice = model ?? settings.get().user.chatModel;
      if (!choice) return false;
      return ctx.chat.defaultService() !== null || choice.providerId !== "local";
    },
    checkClaim: (input, signal) => checks.checkClaim(input, signal),
    now: () => new Date(now()),
  });
  // The example Mind: its Citations are checked once its Documents have been read.
  const examples = createExamples({
    source: adapters.paths.examples,
    dataDir,
    language: () => settings.get().language,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    createMind: (title) => {
      const mind = minds.create(parseCreateMindInput({ title }));
      mindsChanged();
      return mind;
    },
    renameMind: (mindId, title) => {
      minds.rename(mindId, title);
      mindsChanged();
    },
    mindTitle: (mindId) => minds.list().find((mind) => mind.id === mindId)?.title ?? "",
    mindExists: (mindId) => minds.list().some((mind) => mind.id === mindId),
    deleteMind: (mindId) => {
      const at = now();
      const deleted = db.transaction(() => {
        const mind = minds.delete(mindId, at);
        content.remove(mind.id, at);
        return mind;
      });
      content.removed(deleted.id, at);
      mindsChanged();
      layouts.closeDeleted();
      void late.clearMindsFiles?.([deleted.id]);
    },
    restoreMind: (mindId) =>
      recentlyDeleted.restore([{ kind: "mind", id: mindId }], { reopen: true }),
    editMind: (mindId, change) => content.edit(mindId, change),
    linkFolder: (path) => documents.linkedFolders.add(path, true),
    unlinkFolder,
    restoreFolder: (linkedFolderId) => {
      db.transaction(() => {
        const { went } = documents.linkedFolders.restore(linkedFolderId);
        if (went.length > 0) {
          recentlyDeleted.restore(went.map((id) => ({ kind: "document" as const, id })));
        }
      });
    },
    linkedFolderExists: (linkedFolderId) => documents.linkedFolders.has(linkedFolderId),
    documentsIn: (linkedFolderId) => documents.list({ linkedFolderId }),
    mindFolder: (mindId) => minds.get(mindId).folderId,
    now,
    checksRelyOn: (documentIds, exceptMindId) =>
      retention.isRetained("check-result", documentIds, exceptMindId),
    citationsRelyOn: (documentIds, exceptMindId) => {
      const wanted = new Set(documentIds);
      const cited: CitedUnits[] = [];
      eachCitingMind((fragment) => addCitedUnits(fragment, wanted, cited), exceptMindId);
      conversations.addCitedUnits(wanted, cited);
      return cited.length > 0;
    },
    cite: (input) => {
      const hash = documents.currentVersion(input.documentId);
      const units = hash ? documents.pageTexts(input.documentId, hash, null, null) : [];
      const at = locateQuote(units, input.quote, matchingOf(units));
      const checked = recheckCitation(documents, {
        ...input,
        pageFrom: at?.pageFrom ?? null,
        pageTo: at?.pageTo ?? null,
      });
      return at || checked.check !== "found"
        ? checked
        : { ...checked, check: "not-found", checkReason: "quote-not-on-pages" };
    },
    changed: (value) => events.emit("examples.changed", value),
  });
  bind({ examples });
  events.on("document.status", () => examples.documentChanged());
  bind({ isExampleDocument: (documentId) => examples.made().documentIds.includes(documentId) });
  const firstRun = createFirstRun({
    settings,
    examples,
    usageData,
    hasMinds: () => minds.list().length > 0,
    offered: adapters.setupOnFirstRun !== false,
    settingsChanged,
  });
  bindFoldersLinkedBefore();
  // A new version of a Document in a Folder: its Minds' cited claims are checked for contradictions (#112).
  checks.startWatching();
  events.on("document.status", (document) => checks.documentChanged(document));
  // Linked folders and single files are compared with the disk, then watched.
  documents.start();
  const ollamaUrl = (input: unknown) => {
    if (input !== undefined && !isRecord(input)) throw new InvalidInputError("Expected an object.");
    return ollamaBaseUrl(input?.baseUrl);
  };
  const ollamaInstalled = async () => (await adapters.ollamaApp?.installed()) ?? false;
  const localServers = adapters.localServers ?? createLocalServers();
  return {
    examples,
    firstRun,
    layouts,
    leftEmptyNotes,
    localServers,
    ollamaInstalled,
    ollamaUrl,
    redlineChecker,
    wordRedlines,
  };
}

export type Stage20 = Stage19 & ReturnType<typeof setupStartup>;
