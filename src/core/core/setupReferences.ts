import { translate } from "../../shared/i18n";
import { silentLogger } from "../activityLog";
import { addOwnAiReplyCitedUnits } from "../agents/ownAiConversations";
import { withFileChecks } from "../answers/checks/fileChecks";
import { addCitedUnits, type CitedUnits } from "../answers/citedVersions";
import { createRecentlyDeleted } from "../recentlyDeleted";
import { createReferenceChecks } from "../referenceChecks";
import {
  createReferenceImport,
  createReferences,
  REFERENCE_LOOKUP_SENDS,
  REFERENCE_SERVICE_URLS,
} from "../referenceRecords";
import { createSourceHttp } from "../sources/http";
import { wordErrorFields } from "../wordErrors";
import { createWordImports } from "../wordImports";
import type { Stage16 } from "./setupLibrary";

export function setupReferences(ctx: Stage16) {
  const {
    adapters,
    aiUse,
    announceTagged,
    bind,
    canvases,
    citedIn,
    consent,
    content,
    conversations,
    conversationsChanged,
    dataDir,
    db,
    documents,
    eachCitingMind,
    embedding,
    events,
    fileChecks,
    fileUnder,
    late,
    library,
    lifetime,
    liveDocument,
    mindIndex,
    minds,
    mindsChanged,
    now,
    pace,
    paceTimers,
    retention,
    settings,
    sources,
    tags,
    tagsChanged,
    webPages,
  } = ctx;
  // Reference records (#286): read from files as they're processed, edited by the User, and
  // filled by Look up, which sends a DOI or an arXiv id only, with consent, never in local mode.
  const references = createReferences({
    db,
    now,
    consent,
    localOnly: () => embedding.localOnly(),
    urls: { ...REFERENCE_SERVICE_URLS, ...adapters.referenceLookup },
    document: (id) => documents.get(id),
    changed: (list) => events.emit("references.changed", list),
    signal: lifetime.signal,
    pace,
  });
  // Checking a Mind's reference list sends each reference only, to Crossref, OpenAlex
  // and arXiv, once the User starts it where a line says so; never in local mode.
  const referenceChecks = createReferenceChecks({
    consent,
    localOnly: () => embedding.localOnly(),
    http: createSourceHttp(pace, paceTimers),
    urls: adapters.referenceLookup,
    content: withFileChecks(content, fileChecks.content),
    db,
    now,
    progress: (event) => events.emit("referenceCheck.progress", event),
    signal: lifetime.signal,
  });
  // Importing references (#287) reads a file the User chose and sends nothing.
  const referenceImport = createReferenceImport({
    db,
    now,
    documents: () => documents.list({}),
    document: (id) => documents.get(id),
    addDocuments: (paths) => late.addDocuments(paths),
    changed: (list) => events.emit("references.changed", list),
    progress: (done, total) => events.emit("references.importProgress", { done, total }),
  });
  // Look up goes to Crossref or arXiv only when the User asks, so the flow goes nowhere until
  // then; the Privacy page lists each service once the User has decided on it.
  consent.registry.register({
    id: "reference-lookup",
    sends: REFERENCE_LOOKUP_SENDS,
    services: async () => [],
  });
  const wordImports = createWordImports({
    db,
    dataDir,
    content,
    minds,
    requireFolder: (folderId) => void library.folder(folderId),
    async addOriginal(path, folderId) {
      const added = await late.addDocuments([path], folderId === null ? {} : { groupId: folderId });
      const [document] = added.documents;
      if (!document) throw new Error(`The Library skipped it: ${added.skipped[0]?.reason}.`);
      return document.id;
    },
    newVersion: (documentId, path) => documents.newVersionFrom(documentId, path),
    documentChanged: (documentId) => events.emit("document.status", documents.get(documentId)),
    mindsChanged,
    now,
    log: adapters.log ?? silentLogger,
    canConvert: async () =>
      adapters.officeConverter ? await adapters.officeConverter.available() : false,
    mayRead: (mindId, documentId) =>
      ctx.mayRecheckFrom({ mindId, conversationId: null }, documentId),
    readsAll: (mindId) => !ctx.hasWallOutside(mindId),
    recheckCitation: (input) => ctx.recheckIn(input),
  });
  bind({ wordImports });
  wordImports.resume();
  ctx.startupWork.track(
    wordImports
      .addLooks()
      .catch((error: unknown) =>
        (adapters.log ?? silentLogger).error("word.look.failed", wordErrorFields(error)),
      ),
  );
  const recentlyDeleted = createRecentlyDeleted({
    db,
    now,
    documentText: (documentIds) => {
      const wanted = new Set(documentIds);
      const cited: CitedUnits[] = [];
      eachCitingMind((fragment) => addCitedUnits(fragment, wanted, cited));
      conversations.addCitedUnits(wanted, cited);
      addOwnAiReplyCitedUnits(db, wanted, cited, adapters.log);
      retention.addRetainedUnits(wanted, cited);
      documents.purgeText(documentIds, cited);
    },
    say: (key, params) => translate(settings.get().language, key, params),
    minds,
    content,
    conversations,
    documents,
    tags,
    library,
    mindsChanged,
    meetings: {
      transcriptsDeletedWith: (mindId, deletedAt) =>
        late.meetings.transcriptsDeletedWith(mindId, deletedAt),
      recordingDeletedWith: (mindId, deletedAt) =>
        late.meetings.recordingDeletedWith(mindId, deletedAt),
      restoreWith: (mindId, deletedAt) => late.meetings.restoreWith(mindId, deletedAt),
      restored: (restoredMeetings) => {
        const audio = late.meetings.restored(restoredMeetings);
        const meetingIds = restoredMeetings.map((each) => each.meetingId);
        late.meetingFill.restored(meetingIds);
        return {
          lost: audio.lost,
          expired: audio.expired.map(({ mindId, meetingId, memo }) => {
            const documentId = late.meetings.transcriptOf(meetingId);
            return { mindId, memo, transcript: !!documentId && !!liveDocument(documentId) };
          }),
        };
      },
    },
    mindsRestored: (mindIds, reopen) => {
      // A Mind deleted before a restart has no lines in the index's memory, and a restore stores nothing.
      for (const mindId of mindIds) mindIndex.contentStored(mindId);
      wordImports.resume(mindIds);
      if (reopen) late.layouts.reopenClosed(mindIds);
      else late.layouts.forgetClosed(mindIds);
    },
    canvases,
    canvasesRestored: (canvasIds, reopen) => {
      if (reopen) late.layouts.reopenClosed(canvasIds);
      else late.layouts.forgetClosed(canvasIds);
    },
    forgotten: (ids) => {
      late.layouts.forgetClosed(ids);
      aiUse.forget(ids);
      citedIn.forget(ids);
    },
    foldersRestored: (folderIds) => {
      const live = library.folders();
      const bound: string[] = [];
      for (const each of live) {
        if (!folderIds.includes(each.id) || !each.boundFolderId) continue;
        const taken = live.some(
          (other) => !folderIds.includes(other.id) && other.boundFolderId === each.boundFolderId,
        );
        // One Folder a folder (ADR-0030): one bound to it since keeps it, and this comes back plain.
        if (taken) library.unbind(each.id);
        else bound.push(each.boundFolderId);
      }
      if (bound.length > 0) fileUnder(bound);
    },
    conversationsChanged,
    tagsChanged,
    tagged: announceTagged,
  });
  try {
    recentlyDeleted.expire();
  } catch (error) {
    // The app still opens; what is due goes at the next start.
    console.error("Deleting what waited 30 days in Recently deleted failed.", error);
  }
  for (const drop of [sources.dropPurged, webPages.dropPurged, wordImports.dropPurged]) {
    ctx.startupWork.track(drop().catch((error: unknown) => console.error(error)));
  }
  canvases
    .dropPurged()
    .catch((error: unknown) =>
      console.error("Removing the files of Canvases deleted permanently failed.", error),
    );
  return { recentlyDeleted, referenceChecks, referenceImport, references, wordImports };
}

export type Stage17 = Stage16 & ReturnType<typeof setupReferences>;
