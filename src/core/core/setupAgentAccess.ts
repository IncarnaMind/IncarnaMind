import { translate } from "../../shared/i18n";
import { mindScopeIn } from "../../shared/mindScope";
import type { createAgents } from "../agents";
import { replyTurnIdOf } from "../agents/askedChecks";
import { documentTextOf } from "../agents/conversationFilesGather";
import { transcriptTextKey } from "../agents/conversationFilesMeeting";
import { classifyMeetingBlock } from "../agents/meetingNotesGuard";
import { noteDefaultSearchDocuments } from "../agents/noteScopeReach";
import { createAgentScopeCache } from "../agents/scopeCache";
import { chosenScopeAccess } from "../answers/checks/chosenScopeReach";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { outsideCheckAccess } from "../answers/checks/outsideCheckAccess";
import { recheckCitation } from "../answers/citations";
import { CONTENT_SCHEMA_VERSION } from "../api";
import { createPlacedDocuments } from "../documents/placed";
import { NotFoundError } from "../errors";
import { noteTranscripts } from "../meetings/oneItem";
import { isKnownKind } from "../mindAccess";
import { parseCreateMindInput } from "../minds";
import { inFlow } from "../timing/flows";
import { withAgentVersion } from "../versions/wire";
import type { Stage30 } from "./setupAgentPrep";

export function buildAgentAccess(ctx: Stage30): Parameters<typeof createAgents>[0]["access"] {
  const {
    adapters,
    agentChanges,
    agentLibraryLists,
    agentMarkdown,
    agentWordFiles,
    canvases,
    checkRecord,
    checkTargets,
    checkpoints,
    checks,
    citedPages,
    citing,
    content,
    db,
    deckProposals,
    deckUndoLog,
    documents,
    events,
    examples,
    fileCiting,
    folderIdsInScope,
    folderOfNote,
    gatedAutoTitle,
    handOver,
    handedFiles,
    late,
    library,
    listedMinds,
    makeMind,
    mayLeaveOut,
    meetingFill,
    minds,
    newestHandedNote,
    readDeck,
    recordAllAiUse,
    recordExport,
    resolveScope,
    settings,
    transcripts,
    userLibraryVersion,
    versions,
    wall,
    walledDocuments,
    walledFolderId,
  } = ctx;
  let lastLanguage = settings.get().language;
  const languageNow = () => {
    if (!ctx.lifetime.signal.aborted) lastLanguage = settings.get().language;
    return lastLanguage;
  };
  return {
    say: (key, params) => translate(languageNow(), key, params),
    folders: () =>
      library.folders().map((folder) => ({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId,
        keepInside: folder.keepInside,
      })),
    wallOf: (folderId) => library.wallOf(folderId),
    withheldFigure: ctx.agentWithheldFigure,
    foldersInScope: folderIdsInScope,
    // A grant behind a wall reaches what is behind that wall alone, never an inner wall's (#1934,
    // #246): the tree stops at the next wall.
    foldersInside: (folderId) => library.treeFolderIds(folderId),
    ...createAgentScopeCache({
      db,
      documentIdsIn: (folderIds) => library.documentIdsIn(folderIds),
      unfiledDocumentIds: () => library.unfiledDocumentIds(),
      walledFolderId,
      walledDocuments,
      exampleDocumentIds: () => examples.made().documentIds,
      exampleNoteIds: () => examples.made().mindIds,
      nonSourceIds: () => documents.nonSourceIds(),
      hasLiveMeetings: () => late.liveMeetings.size > 0,
      hasNoteTranscripts: () => noteTranscripts(db).length > 0,
      allOpenSearchableCount: () => documents.allOpenSearchableCount(),
    }),
    noteTranscripts: () => noteTranscripts(db),
    fileQuotesInParts: {
      readUnitsInPages: (documentId, pace) => documents.readUnitsInPages(documentId, pace),
      versionNow: (documentId) => documents.versionNow(documentId),
      keepMatching: (documentId, contentHash, lostLigatures) =>
        citing.keepMatching(documentId, contentHash, { lostLigatures }),
    },
    earlierMeetingNotes: (mindId) =>
      meetingFill.earlierNotes(mindId, (element) => classifyMeetingBlock(element) === null),
    transcriptKeyNow: (documentId) =>
      transcriptTextKey(
        documentTextOf(
          {
            readUnits: (id) => documents.readUnits(id).units,
            speakersOf: (id) => documents.speakersOf(id),
          },
          documentId,
        ),
      ),
    refreshLiveTranscripts: (documentIds) => {
      if (!transcripts) return;
      const live = [...late.liveMeetings].flatMap(([meetingId, documentId]) =>
        documentId && documentIds.includes(documentId) ? [{ meetingId, documentId }] : [],
      );
      if (live.length === 0) return;
      const ids = live.map((each) => each.documentId);
      const before = new Map(documents.getMany(ids).map((doc) => [doc.id, doc.contentHash]));
      return Promise.all(
        live.map(({ meetingId }) => transcripts.refresh(meetingId, { waitForPassages: true })),
      ).then(() =>
        documents
          .getMany(ids)
          .filter((doc) => before.get(doc.id) !== doc.contentHash)
          .map((doc) => doc.id),
      );
    },
    // Without the reranker: it costs about a second a search (ADR-0009), and an agent's
    // search must answer in well under 100 ms.
    search: (query, documentIds, parameters, signal) =>
      documents.searchCheckPassages(query, { documentIds, parameters, signal }),
    searchPage: (query, documentIds, options) => documents.searchPage(query, documentIds, options),
    phraseDocuments: (phrases, documentIds) => documents.phraseDocuments(phrases, documentIds),
    passage: (passageId) => documents.passage(passageId),
    passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
    citationSource: (passageId) => documents.citationSource(passageId),
    pageTexts: (documentId, contentHash, from, to) =>
      documents.pageTexts(documentId, contentHash, from, to),
    passagesCovering: (documentId, from, to, overlapping) =>
      documents.passagesCovering(documentId, from, to, overlapping),
    wholeFile: (source, signal) =>
      documents.readWholeTable(source.documentId, source.contentHash, signal),
    unreadParts: (documentId) => {
      const doc = documents.getMany([documentId])[0];
      return doc ? { parts: doc.unreadParts, unknown: doc.unreadPartsUnknown } : null;
    },
    ...(adapters.analysisRuntime && { analysisRuntime: adapters.analysisRuntime }),
    ...(adapters.canvasFiles && { readNamed: adapters.canvasFiles.readNamed }),
    ...(adapters.pictures && { pictures: adapters.pictures }),
    language: () => settings.get().language,
    libraryLists: agentLibraryLists,
    libraryVersion: userLibraryVersion,
    citing,
    citeFile: (path, quote, agent, reaches) => fileCiting.cite(path, quote, agent, reaches),
    citedOutside: (documentId) =>
      db.get(
        "SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NULL AND cited_by IS NOT NULL",
        [documentId],
      ) !== undefined,
    citedFiles: () => documents.citedFiles(),
    notCited: (passageId) => documents.citationSource(passageId)?.notCited ?? false,
    recheck: (input) => recheckCitation(documents, input),
    keptCitationTexts: () => documents.keptCitationTexts(),
    citationsMade: (citations) => citedPages.citationsMade(citations),
    minds: () => {
      const walled = wall.hasAnyWall();
      return listedMinds().flatMap((mind) => {
        if (!isKnownKind(mind.kind)) return [];
        const gated =
          mind.title === "" && mind.autoTitle !== "" && (walled || mayLeaveOut(mind.id));
        return [gated ? { ...mind, autoTitle: gatedAutoTitle(mind) } : mind];
      });
    },
    fileCheckTarget: checkTargets.mind,
    savedAgain: (check, stop) => late.checkedFileNow.outside(check, stop),
    checkedDocumentOf: (targetId) => checkTargets.documentOf(targetId)?.id ?? null,
    exampleNotes: () => examples.made().mindIds,
    exampleDocuments: (mindId) => examples.documentsOf(mindId),
    duplicatedFrom: (mindId) => minds.duplicatedFrom(mindId),
    documentsNamed: (documentIds) => {
      const partial = new Map(
        documents.unreadPartial(documentIds).map((each) => [each.id, each.notRead]),
      );
      return documents.named(documentIds).map((document) => {
        const notRead = partial.get(document.id) ?? null;
        return { ...document, ...(notRead !== null && { notRead }) };
      });
    },
    placed: createPlacedDocuments(db, ctx.dataDir),
    documentFileNames: (documentIds) => documents.fileNames(documentIds),
    unreadPartial: (documentIds) => documents.unreadPartial(documentIds),
    withoutPassages: (documentIds) => documents.withoutPassages(documentIds),
    allWithoutPassages: () => documents.withoutPassages(),
    searchableLanguages: (documentIds) => documents.searchableLanguages(documentIds),
    liveDocuments: () => documents.names(),
    mindBlocks: checkTargets.peek,
    mindReadOnly: (mindId) =>
      replyTurnIdOf(mindId) === null &&
      fileCheckIdOf(mindId) === null &&
      content.contentVersion(mindId) > CONTENT_SCHEMA_VERSION,
    editMind: (mindId, change) => content.edit(mindId, change),
    ...agentChanges.access,
    checkpoint: (mindId) => {
      checkpoints.save(mindId, "accept");
    },
    recordAiUse: (inputs) => recordAllAiUse(inputs),
    noteChanged: withAgentVersion(events.emit, versions.saveAiCheckpoint),
    ...(adapters.agents?.openNoteEditor && { openNoteEditor: adapters.agents.openNoteEditor }),
    ...(adapters.agents?.beforeCall && { beforeCall: adapters.agents.beforeCall }),
    mindMarkdown: agentMarkdown,
    noteSearchScope: (mindId) =>
      noteDefaultSearchDocuments(
        db,
        mindId,
        content.readSettings(mindId, mindScopeIn),
        resolveScope,
      ),
    ...chosenScopeAccess(content, resolveScope, documents, wall),
    createMind: (title, folderId) => makeMind(parseCreateMindInput({ title, folderId })),
    checkNote: (mindId, documentIds, outsideLists) =>
      inFlow("check-mind", () =>
        checks.checkMindOutside(mindId, new Set(documentIds), outsideLists),
      ),
    ...outsideCheckAccess(checks, adapters, (mindId) =>
      noteTranscripts(db).flatMap((each) => {
        const contentHash = each.mindId === mindId && documents.versionNow(each.documentId);
        const recording = [...late.liveMeetings.values()].includes(each.documentId);
        return contentHash ? [{ documentId: each.documentId, contentHash, recording }] : [];
      }),
    ),
    ...checks.referenceQuestions,
    checkRecord: (mindId, reach, libVersion) =>
      checkRecord.build(mindId, reach, libVersion ?? null),
    allowFixQuote: (pairingId, mindId, sentence) => late.allowFixQuote(pairingId, mindId, sentence),
    show: (place) => events.emit("agents.citationShown", place),
    opened: (opened) => events.emit("agents.opened", opened),
    canvases,
    canvasChanged: (change) => events.emit("agents.canvasChanged", change),
    handedAt: (pairingId, path) => handedFiles.atPath(pairingId, path),
    handedNote: newestHandedNote,
    handedFileOfMind: (mindId) => handedFiles.ofMind(mindId)?.file.id ?? null,
    handedPairing: (targetId) =>
      fileCheckIdOf(targetId) === null
        ? null
        : (handedFiles.ofMind(targetId)?.file.pairingId ?? null),
    handOver: (input) => handOver.handOver(input),
    handedCheck: (mindId, waitMs, reach, signal) =>
      handOver.handedCheck(mindId, waitMs, reach, signal),
    wordFile: (source, at, reaches) => agentWordFiles.write(source, at, reaches),
    saveWordFile: async (source, fileName, data, asks) => {
      const saved = await agentWordFiles.save(
        fileName,
        data,
        source.kind === "note" ? folderOfNote(source.mindId) : source.folderId,
        asks,
      );
      if (saved.kind === "saved" && !saved.alreadySaved) {
        recordExport({ format: "docx", includeQuestions: false });
      }
      return saved;
    },
    deckDocument: (id) => {
      const handedById = handedFiles.get(id);
      const docId = handedById?.documentId ?? id;
      try {
        const doc = documents.get(docId);
        const handed = handedById ?? handedFiles.holding(doc.id)[0] ?? null;
        const folder = library.folderOfDocument(doc.id);
        return {
          id: doc.id,
          name: doc.name,
          kind: doc.kind,
          contentHash: doc.contentHash,
          currentFolderIds: folder ? [folder] : [],
          handed: handed ? { pairingId: handed.pairingId } : null,
        };
      } catch (error: unknown) {
        if (!(error instanceof NotFoundError)) {
          deckUndoLog.error("deck.agentLookup.failed", {
            documentId: docId,
            error: error instanceof Error ? error.name : "unknown",
            message: error instanceof Error ? error.message : String(error),
          });
        }
        return null;
      }
    },
    readDeckBytes: (documentId) => readDeck(documentId),
    proposeDeckChanges: (input) => deckProposals.propose(input),
    checksWritten: () => settings.get().user.checkAssistantWrites,
    ...(adapters.agentCheckWaitMs !== undefined && { checkWaitMs: adapters.agentCheckWaitMs }),
  };
}
