import { translate } from "../../shared/i18n";
import { mindScopeIn } from "../../shared/mindScope";
import { mindName } from "../../shared/naming";
import { verificationOf } from "../../shared/verification";
import { silentLogger } from "../activityLog";
import type { OwnAiClient } from "../adapters";
import { checkNoteOfVersion } from "../agentFiles/earlierCheckNotes";
import { HOSTED_CHECK_SENDS, serviceOf } from "../agents";
import { replyTurnIdOf } from "../agents/askedChecks";
import { formatDocumentUnitsText } from "../agents/conversationFilesFormat";
import { snapshotLiveMeetingTranscripts } from "../agents/conversationFilesMeeting";
import { createCoreConversationFiles } from "../agents/conversationFilesWiring";
import { createHostedConsent } from "../agents/hostedConsent";
import { createHostedReach } from "../agents/hostedReach";
import { createItemCheckers } from "../agents/itemCheckers";
import { createNoteCheckShares } from "../agents/noteCheckShares";
import { createNoteQuoteGate } from "../agents/noteQuoteGate";
import { createResolveAskScope } from "../agents/noteScopeReach";
import { noteTitles } from "../agents/noteTitles";
import { ownCheckCoreFeedback } from "../agents/ownCheckFeedback";
import { createOwnAiChecks } from "../agents/ownRun";
import { createCheckItems } from "../answers/checks/checkItems";
import { createCheckMarks } from "../answers/checks/checkMarks";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { createFixedSince } from "../answers/checks/fixedSince";
import { holdWhileChecked } from "../answers/checks/heldWhileChecked";
import { takeViewsBack } from "../answers/checks/landingKeep";
import { type AgentPairing, CONTENT_SCHEMA_VERSION } from "../api";
import { meetingRecord } from "../meetings";
import type { Stage33 } from "./setupMeetingBriefs";

export function setupOwnAiChecks(ctx: Stage33) {
  const {
    adapters,
    agentMarkdown,
    agentMarkdownCopy,
    agents,
    bind,
    canvases,
    chat,
    checkTargets,
    checks,
    consent,
    content,
    db,
    documents,
    embedding,
    events,
    examples,
    fileChecks,
    filesClosing,
    gatedAutoTitle,
    handedMarks,
    hasWallOutside,
    keepResults,
    late,
    library,
    lifetime,
    mayRecheckIn,
    meetings,
    mindExists,
    minds,
    onUsageDisabled,
    resolveScope,
    settings,
    transcriptName,
    transcripts,
    usageData,
    wall,
    walledFolderName,
  } = ctx;
  const hostedConsent = createHostedConsent(consent);
  const { ownAi } = adapters;
  const hosted = createHostedReach({
    agents,
    minds,
    checkTargets,
    documents,
    embedding,
    consent,
    ownAi,
    events,
  });
  const hostedTitles = noteTitles({ minds: () => minds.list(), gatedAutoTitle });
  const hostedTitleOf = (mindId: string) =>
    fileCheckIdOf(mindId) !== null
      ? checkTargets.title(mindId)
      : hostedTitles.titleForAi(mindId) || translate(settings.get().language, "mind.untitled");
  const hostedNoteStatus = () => {
    const untitled = translate(settings.get().language, "mind.untitled");
    const byId = new Map(minds.list().map((each) => [each.id, mindName(each) || untitled]));
    return (mindId: string, fallback: string) => {
      const live = byId.get(mindId);
      return live !== undefined
        ? { title: live, deleted: false }
        : { title: fallback || translate(settings.get().language, "mind.deleted"), deleted: true };
    };
  };
  let activeBuiltInChecks = 0;
  const activeOwnChecks = new Set<string>();
  const releaseWholeTablesIfIdle = () => {
    if (activeBuiltInChecks === 0 && activeOwnChecks.size === 0) documents.clearWholeTables();
  };
  const withWholeTableRelease = async <T>(run: () => Promise<T>): Promise<T> => {
    activeBuiltInChecks += 1;
    try {
      return await run();
    } finally {
      activeBuiltInChecks -= 1;
      releaseWholeTablesIfIdle();
    }
  };
  const noteCheckShares = createNoteCheckShares();
  const everInstalledOwnAi = new Set<OwnAiClient>();
  const isTickedOnlyOwnAi = (pairing: AgentPairing) =>
    agents.settings().tickedOnly?.includes(pairing.id) === true;
  const log = adapters.log ?? silentLogger;
  const ownAiChecks = createOwnAiChecks({
    runner: adapters.ownAi,
    ...(adapters.requestTraces && { requestTraces: adapters.requestTraces }),
    askable: hosted.checkAskable,
    checkGrant: agents.checkGrant,
    acquireShare: (mindId) => noteCheckShares.acquire(mindId),
    replyCheckGrant: agents.replyCheckGrant,
    ensureReachable: () => agents.ensureReachable(),
    documentsCurrent: (stop, mindId, allDocuments) =>
      documents.savedAgain.settled(stop, () => checks.searchedDocuments(mindId, allDocuments)),
    consented: (pairing) => hostedConsent(pairing, HOSTED_CHECK_SENDS),
    heldBack: hosted.checkHeldBack,
    mindReadOnly: (mindId) =>
      replyTurnIdOf(mindId) === null &&
      fileCheckIdOf(mindId) === null &&
      content.contentVersion(mindId) > CONTENT_SCHEMA_VERSION,
    ...ownCheckCoreFeedback(events, checks, hosted.checkReach),
    ...(adapters.ownAiCheckMs !== undefined && { checkMs: adapters.ownAiCheckMs }),
    mostPrograms: adapters.checkProgramsAtOnce,
    onReachChange: hosted.onReachChange,
    started: (event) => {
      activeOwnChecks.add(event.mindId);
      events.emit("agents.ownCheckStarted", event);
    },
    ended: (end) => {
      activeOwnChecks.delete(end.mindId);
      agents.oneOffUses.ended(end.mindId);
      releaseWholeTablesIfIdle();
      events.emit("agents.ownCheck", end);
    },
    quiet: (event) => events.emit("agents.ownCheckQuiet", event),
    replyEnded: (end) => {
      releaseWholeTablesIfIdle();
      events.emit("agents.replyCheck", end);
    },
    titleOf: hostedTitleOf,
    clock: () => (adapters.now?.() ?? new Date()).getTime(),
    usageEnabled: () => usageData.isSending(),
    onCheckRun: (fields) => usageData.record({ event: "check_run", fields }),
    onPreflightInvalidated: (client) => late.ownAiConversations.invalidatePreflight(client),
    isTickedOnly: isTickedOnlyOwnAi,
    everInstalled: everInstalledOwnAi,
    lifetime: lifetime.signal,
    log,
  });
  bind({ ownAiChecks, acpNarrowChecks: undefined });
  onUsageDisabled.push(() => checks.clearUsage());
  onUsageDisabled.push(() => ownAiChecks.clearUsage());
  const noModelForChecks = async () => {
    const readiness = await chat.readiness(undefined, "checks");
    return !readiness.ready && readiness.reason === "no-provider";
  };
  const checkItems = createCheckItems({
    fileChecks,
    document: (documentId) => documents.get(documentId),
    readAgain: ctx.checkedFileNow.readAgain,
    makeCheck: (input) => checks.makeCheck(input),
    keepResults,
    refreshUnread: checks.refreshUnread,
    canvas: (canvasId) => canvases.get(canvasId),
    checkTarget: holdWhileChecked(fileChecks, events.on, (request, signal, keep) =>
      withWholeTableRelease(() => checks.checkTarget(request, { signal, keep })),
    ),
    askAgainForAdded: (targetId, added) => checks.askAgainForAdded(targetId, added),
    noModelSetUp: noModelForChecks,
    takeViewsBack: (mindId, ids) => content.edit(mindId, (blocks) => takeViewsBack(blocks, ids)),
    cancel: (requestId) => checks.cancel(requestId),
    runningBuiltIn: () => checks.runningChecks(),
    ownAi: {
      ...ownAiChecks,
      check: (targetId, pairingId, again, allDocuments) =>
        agents.oneOffUses.press(targetId, pairingId, () =>
          ownAiChecks.check(targetId, pairingId, again, allDocuments),
        ),
      checkReply: async (turnId, pairingId) =>
        ownAiChecks.checkReply(late.replyToCheck(turnId), pairingId),
    },
    inConversation: () => late.acpNarrowChecks,
    checkers: createItemCheckers({
      runner: adapters.ownAi,
      hosted,
      consent,
      inConversation: async (mindId) => (await late.acpNarrowChecks?.checkers(mindId)) ?? [],
    }),
    marksOf: createCheckMarks({
      marked: (targetId) => handedMarks(targetId, null),
      peek: checkTargets.peek,
      unmarked: (targetId) => checks.toJudgeOutside(targetId, true),
    }),
    fixedSince: createFixedSince({
      fileChecks,
      marked: (targetId) => handedMarks(targetId, null),
    }),
    noteOfVersion: (documentId, contentHash) => {
      const mindId = checkNoteOfVersion(db, documentId, contentHash);
      return mindId !== null && mindExists(mindId) ? mindId : null;
    },
    noteState: (mindId) => content.state(mindId),
    checksFile: (mindId) =>
      mindExists(mindId) &&
      content.peek(
        mindId,
        (fragment) => fragment.doc !== null && verificationOf(fragment.doc) !== null,
      ),
  });
  bind({ checkItems, checkRunning: () => checkItems.anyRunning() });
  const { allowDocumentQuote, allowFixQuote, fixQuoteVerifiable } = createNoteQuoteGate({
    liveDocuments: () => documents.names(),
    readableDocumentIds: (pairingId, mindId, documentIds) =>
      agents.reads(pairingId, { folderIds: [], documentIds }, mindId).documentIds,
    mayRecheckIn,
    walledFolderName,
    hasWallOutside,
    peekMind: checkTargets.peek,
  });
  bind({ allowFixQuote });
  const resolveAskScope = createResolveAskScope({
    db,
    readMindScope: (mindId) => content.readSettings(mindId, mindScopeIn),
    resolveScope,
    exampleDocumentsOf: (mindId) => examples.documentsOf(mindId),
    folderOfMind: (mindId) => minds.list().find((each) => each.id === mindId)?.folderId ?? null,
    folderDocuments: (pairingId, folderIds, mindId) =>
      agents.folderDocuments(pairingId, folderIds, mindId, { hosted: true }),
  });
  const files = createCoreConversationFiles({
    adapters,
    db,
    agents,
    mindScope: (mindId) => content.readSettings(mindId, mindScopeIn),
    resolveScope,
    documentWalls: () => wall.walledByDocument(),
    askScope: resolveAskScope,
    library,
    documents,
    mindIndex: ctx.mindIndex,
    liveTranscripts: () =>
      snapshotLiveMeetingTranscripts({
        meetings: meetings.list(),
        minds: minds.list(),
        gatedAutoTitle,
        docById: new Map(documents.rows().map((row) => [row.id, row])),
        transcriptName: (meetingId) => transcriptName(meetingRecord(db, meetingId)),
        confirmedCues: (meetingId) => transcripts?.confirmedCues(meetingId) ?? [],
        linesEndAt: (meetingId) => transcripts?.linesEndAt(meetingId) ?? 0,
        speakersOf: (documentId) => documents.speakersOf(documentId),
        formatUnits: formatDocumentUnitsText,
      }),
    minds,
    gatedAutoTitle,
    mindMarkdown: agentMarkdown,
    mindMarkdownCopy: agentMarkdownCopy,
    activeConversationIds: () => late.ownAiConversations.activeConversationIds(),
    mayHoldFiles: (pairingId) =>
      !embedding.localOnly() &&
      agents
        .settings()
        .pairings.some((p) => p.id === pairingId && consent.allows("hosted-agents", serviceOf(p))),
    onClearLeftBehind: (path) => events.emit("agents.filesClearLeftBehind", { path }),
    lifetime: lifetime.signal,
    filesClosing: filesClosing.signal,
    filesWork: filesClosing.flows,
    events,
  });
  return {
    allowDocumentQuote,
    allowFixQuote,
    checkItems,
    ...files,
    everInstalledOwnAi,
    fixQuoteVerifiable,
    hosted,
    hostedConsent,
    hostedNoteStatus,
    hostedTitles,
    isTickedOnlyOwnAi,
    noModelForChecks,
    noteCheckShares,
    ownAiChecks,
    resolveAskScope,
    withWholeTableRelease,
  };
}

export type Stage34 = Stage33 & ReturnType<typeof setupOwnAiChecks>;
