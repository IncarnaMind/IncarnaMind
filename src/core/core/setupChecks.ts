import { translate } from "../../shared/i18n";
import { mindName } from "../../shared/naming";
import { silentLogger } from "../activityLog";
import { replyTurnIdOf } from "../agents/askedChecks";
import { createChecks } from "../answers/checks";
import { dispatchNarrowOwnAiCheck } from "../answers/checks/checkAnywayPolicy";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { createFileShapes } from "../answers/checks/fileShapes";
import { createReplyContent } from "../answers/checks/replyContent";
import { CLAIM_TIME_LIMIT_MS } from "../answers/checks/runCheck";
import { AFTER_NEW_VERSION_MS } from "../answers/checks/watch";
import { recheckCitation } from "../answers/citations";
import { picturesReadSince } from "../documents/pictures/readSince";
import { NotFoundError } from "../errors";
import { callOfTranscript } from "../meetings";
import { hasPendingMindChanges } from "../mindContent";
import { checkRunFields } from "../ownAiUsage";
import type { Stage10 } from "./setupEdits";

export function setupChecks(ctx: Stage10) {
  const {
    adapters,
    answerEngine,
    background,
    bind,
    capLeft,
    chat,
    checkTargets,
    consent,
    content,
    db,
    documentVersions,
    documents,
    embedding,
    events,
    evidence,
    fileChecks,
    folderOfNote,
    gatedAutoTitle,
    late,
    libraryListsOf,
    lifetime,
    meter,
    minds,
    paceTimers,
    pdfPasswords,
    recordAllAiUse,
    repliesOut,
    resolveScope,
    retention,
    scopeDocuments,
    searchedScope,
    settings,
    unreadIn,
    usageData,
    walledDocument,
    walledFolder,
    walledFolderName,
    writableMind,
  } = ctx;
  bind({ replyTurns: null });
  const replyContent = createReplyContent({
    turn: (turnId) => late.replyTurns?.turnForCheck(turnId) ?? null,
    saveCheckDoc: (turnId, bytes) => late.replyTurns?.saveCheckDoc(turnId, bytes),
    turnIdOf: replyTurnIdOf,
  });
  bind({ replyContent });
  const checks = createChecks({
    repliesOut,
    onRunning: (event) => events.emit("check.running", event),
    usageEnabled: () => usageData.isSending(),
    onCheckRun: (run) =>
      usageData.record({
        event: "check_run",
        fields: checkRunFields({
          startedBy: "button",
          program: "in-app",
          outcome: run.outcome,
          durationMs: run.durationMs,
          verdicts: run.verdicts,
        }),
      }),
    replyTarget: {
      content: replyContent,
      scopeMindId: (turnId) => late.replyTurns?.mindIdOfTurn(turnId) ?? null,
    },
    // The call a Transcript's Passage is from, for an Answer asked in a Note that holds a call (#3005).
    callMark: (callIn, documentId) => {
      const own = callIn === null ? null : late.noteCallOf(callIn);
      const call = own ? callOfTranscript(db, documentId) : null;
      return call && own
        ? {
            thisCall: own.transcript === documentId,
            note:
              minds.locate(call.mindId)?.name ||
              translate(settings.get().language, "mind.untitled"),
            startedAt: call.startedAt,
          }
        : null;
    },
    closed: lifetime.signal,
    language: () => settings.get().language,
    // What a check reads of the Documents as it runs: their words, names and whether it may use
    // them. Its scope, their Folders and Tags are taken when the run starts (#2532).
    libraryState: () =>
      JSON.stringify(
        documents
          .rows()
          .map((document) => [
            document.id,
            document.name,
            document.title,
            document.contentHash,
            document.status,
            document.notCited,
            document.ownFile,
            document.counted,
            document.readHiddenSheets,
          ]),
      ),
    content,
    fileTarget: { content: fileChecks.content },
    requireMind: (mindId) => {
      if (fileCheckIdOf(mindId) === null) writableMind(mindId);
      else if (!checkTargets.exists(mindId))
        throw new NotFoundError({ key: "error.check.notFound" });
    },
    existingCheck: (documentId, contentHash) =>
      fileChecks.find(documentId, contentHash)?.targetId ?? null,
    createCheck: (documentId, contentHash, readAgain) =>
      (readAgain
        ? fileChecks.createReading(documentId, contentHash)
        : fileChecks.create(documentId, contentHash)
      ).targetId,
    document: (documentId) => documents.get(documentId),
    onStatus: (listener) => events.on("document.status", listener),
    readUnitsInPages: (documentId, pace) => documents.readUnitsInPages(documentId, pace),
    units: (documentId) => documents.readUnits(documentId).units,
    passagesByWords: (query, limit, documentIds) =>
      documents.checkPassagesByWords(query, limit, documentIds),
    ...createFileShapes({
      document: (documentId) => documents.get(documentId),
      filePath: (documentId) => documents.filePath(documentId),
      pdfPassword: (documentId) => pdfPasswords.of(documentId),
      log: adapters.log ?? silentLogger,
    }),
    watch: {
      minds: () => minds.list().map((mind) => ({ id: mind.id, folderId: mind.folderId })),
      documentVersions,
      background,
      runCost: (runId) => meter.runCost(runId),
      delayMs: adapters.contradictionWatch?.delayMs ?? AFTER_NEW_VERSION_MS,
      log: adapters.log ?? silentLogger,
    },
    claimTimeLimitMs: adapters.contradictionWatch?.claimTimeLimitMs ?? CLAIM_TIME_LIMIT_MS,
    timers: paceTimers,
    sleep: ctx.sleep,
    ...(adapters.contradictionWatch?.sortTimeLimit && {
      sortTimeLimit: adapters.contradictionWatch.sortTimeLimit,
    }),
    mindFolder: (mindId) =>
      fileCheckIdOf(mindId) === null ? minds.get(mindId).folderId : folderOfNote(mindId),
    mindTitle: (targetId) => {
      if (replyTurnIdOf(targetId) !== null || fileCheckIdOf(targetId) !== null)
        return checkTargets.title(targetId);
      const mind = minds.get(targetId);
      return mindName({ ...mind, autoTitle: gatedAutoTitle(mind) });
    },
    walledFolder,
    walledDocument,
    walledFolderName,
    hasWallOutside: ctx.hasWallOutside,
    mayRecheckIn: ctx.mayRecheckIn,
    blockedDocuments: ctx.wall.blockedDocuments,
    searchedScope,
    originalOf: (mindId) =>
      checkTargets.originalOf(
        mindId,
        late.wordImports.originalOf(mindId),
        minds.duplicatedFrom(mindId),
      ),
    defaultModel: () => settings.get().user.chatModel,
    modelInUse: (own) => chat.modelInUse(own),
    recordAiUse: (inputs) => recordAllAiUse(inputs),
    chat,
    consent,
    localOnly: () => embedding.localOnly(),
    resolveScope,
    scopeDocuments,
    unread: unreadIn,
    evidence,
    checkedFileNow: (targetId, stop) => late.checkedFileNow.require(targetId, stop),
    ...(adapters.analysisRuntime && { analysisRuntime: adapters.analysisRuntime }),
    libraryLists: libraryListsOf,
    documents: {
      searchableCount: (documentIds) => documents.searchableCount(documentIds ?? undefined),
      unsearchable: (documentIds) => documents.unsearchable(documentIds ?? undefined),
      searchableIds: (documentIds) => documents.searchableIds(documentIds ?? undefined),
      searchableBySize: (documentIds) => documents.searchableBySize(documentIds ?? undefined),
      searchableHasSheets: (documentIds) => documents.searchableHasSheets(documentIds ?? undefined),
      passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
      joinedAfter: (documentIds, since, folderIds) =>
        documents.searchableJoinedAfter(documentIds ?? undefined, since, folderIds),
      picturesReadSince: (documentIds, since) => {
        const read = picturesReadSince(db, documentIds, since);
        const ids = new Set(documents.searchableIds(read.map(({ documentId }) => documentId)));
        return read.filter(({ documentId }) => ids.has(documentId));
      },
      sharingAmong: documents.textCopies.sharingAmong,
      sharingAmongInSlices: documents.textCopies.sharingAmongInSlices,
      names: () => documents.names(),
      stillReading: () => documents.stillReadingIds(),
      live: (documentIds) => documents.getMany(documentIds),
      passages: (documentId) => documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER),
      batesHolders: (prefix, identifier) => documents.batesHolders(prefix, identifier),
      searchableLanguages: (documentIds) => documents.searchableLanguages(documentIds ?? undefined),
      savedBySearch: (documentId) => documents.getMany([documentId])[0]?.web?.origin === "search",
      getMany: (documentIds) => documents.getMany(documentIds),
      unreadPartial: (documentIds) => documents.unreadPartial(documentIds),
      citationSource: (passageId) => documents.citationSource(passageId),
      pageTexts: (documentId, contentHash, from, to) =>
        documents.pageTexts(documentId, contentHash, from, to),
      wholeFile: (source, signal) =>
        documents.readWholeTable(source.documentId, source.contentHash, signal),
      unreadParts: (documentId) => {
        const doc = documents.getMany([documentId])[0];
        return doc ? { parts: doc.unreadParts, unknown: doc.unreadPartsUnknown } : null;
      },
      documentDate: (documentId) => documents.documentDate(documentId),
      speakers: (documentId) => documents.speakersOf(documentId),
      othersHoldTerms: (text, except, documentIds, leftOut) =>
        documents.othersHoldTerms(text, except, documentIds, leftOut),
    },
    engine: answerEngine,
    ownAiCheckSentences: (input) =>
      dispatchNarrowOwnAiCheck(input, late.ownAiChecks, late.acpNarrowChecks, (id) =>
        late.agents.askable(id),
      ),
    ownAiCheckRunning: (mindId) =>
      late.ownAiChecks.isRunning(mindId) || (late.acpNarrowChecks?.isRunning(mindId) ?? false),
    retention,
    recheckCitation: (citation) => recheckCitation(documents, citation),
    estimateRead(model, read) {
      const metered = chat.metered(model ?? undefined);
      return metered && meter.estimateRead(metered, read);
    },
    readSpent: (requestId, currency) => meter.runSpent(requestId, currency),
    capLeft,
    checkingEarly: (event) => events.emit("mindCheck.early", event),
    decision: (service) => late.decisionChoice.reader(service),
    waiting: (id, until) =>
      events.emit("rateLimit.waiting", {
        id,
        resumesAt: until === null ? null : new Date(until).toISOString(),
      }),
    now: () => adapters.now?.() ?? new Date(),
  });
  bind({ checks });
  bind({
    retainCheckEvidence: (mindId) => {
      try {
        if (
          content.isLoaded(mindId) &&
          content.read(mindId, (blocks) => blocks.doc !== null && hasPendingMindChanges(blocks.doc))
        )
          return;
        checks.retainEvidence(mindId);
      } catch (error) {
        // Runs inside mindContent's save transaction; bad check-mark evidence must never fail a save.
        (adapters.log ?? silentLogger).warn("checks.retainEvidence.failed", {
          mindId,
          error: error instanceof Error ? error.name : String(error),
        });
      }
    },
  });
  return { checks, replyContent };
}

export type Stage11 = Stage10 & ReturnType<typeof setupChecks>;
