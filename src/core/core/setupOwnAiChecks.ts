import { translate } from "../../shared/i18n";
import { mindScopeIn } from "../../shared/mindScope";
import { mindName } from "../../shared/naming";
import { verificationOf } from "../../shared/verification";
import { silentLogger } from "../activityLog";
import type { OwnAiClient } from "../adapters";
import { checkNoteOfVersion } from "../agentFiles/earlierCheckNotes";
import { agentServiceOf, HOSTED_CHECK_SENDS, serviceOf } from "../agents";
import { replyTurnIdOf } from "../agents/askedChecks";
import { formatDocumentUnitsText } from "../agents/conversationFilesFormat";
import { snapshotLiveMeetingTranscripts } from "../agents/conversationFilesMeeting";
import { createCoreConversationFiles } from "../agents/conversationFilesWiring";
import { createHostedReach } from "../agents/hostedReach";
import { createNoteCheckShares } from "../agents/noteCheckShares";
import { createNoteQuoteGate } from "../agents/noteQuoteGate";
import { createResolveAskScope } from "../agents/noteScopeReach";
import { noteTitles } from "../agents/noteTitles";
import { ownCheckCoreFeedback } from "../agents/ownCheckFeedback";
import { createOwnAiChecks } from "../agents/ownRun";
import { createCheckItems } from "../answers/checks/checkItems";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { createKeptResults } from "../answers/checks/keptResults";
import { checkedSentences } from "../answers/checks/sentences";
import { type AgentPairing, CONTENT_SCHEMA_VERSION, type DataKind } from "../api";
import { ConsentDeclinedError, NotFoundError } from "../errors";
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
  /** Whether the User's consent lets IncarnaMind start this agent to send `sends`, asking once if not. */
  const hostedConsent = async (pairing: AgentPairing, sends: readonly DataKind[]) => {
    const service = agentServiceOf(pairing);
    // Taken back in Settings › Privacy: the job goes by the link until the User allows it again.
    if (consent.takenBack("hosted-agents", service)) return false;
    try {
      await consent.ensure("hosted-agents", service, sends);
      return true;
    } catch (error) {
      if (error instanceof ConsentDeclinedError) return false;
      throw error;
    }
  };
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
        : { title: fallback || untitled, deleted: true };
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
  const ownAiChecks = createOwnAiChecks({
    runner: adapters.ownAi,
    ...(adapters.requestTraces && { requestTraces: adapters.requestTraces }),
    askable: hosted.checkAskable,
    checkGrant: agents.checkGrant,
    acquireShare: (mindId) => noteCheckShares.acquire(mindId),
    replyCheckGrant: agents.replyCheckGrant,
    ensureReachable: () => agents.ensureReachable(),
    consented: (pairing) => hostedConsent(pairing, HOSTED_CHECK_SENDS),
    heldBack: hosted.checkHeldBack,
    mindReadOnly: (mindId) =>
      replyTurnIdOf(mindId) === null &&
      fileCheckIdOf(mindId) === null &&
      content.contentVersion(mindId) > CONTENT_SCHEMA_VERSION,
    ...ownCheckCoreFeedback(events, checks, hosted.checkReach),
    ...(adapters.ownAiCheckMs !== undefined && { checkMs: adapters.ownAiCheckMs }),
    onReachChange: hosted.onReachChange,
    started: (event) => {
      activeOwnChecks.add(event.mindId);
      events.emit("agents.ownCheckStarted", event);
    },
    ended: (end) => {
      activeOwnChecks.delete(end.mindId);
      releaseWholeTablesIfIdle();
      events.emit("agents.ownCheck", end);
    },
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
    log: adapters.log ?? silentLogger,
  });
  bind({ ownAiChecks });
  bind({ acpNarrowChecks: undefined });
  onUsageDisabled.push(() => checks.clearUsage());
  onUsageDisabled.push(() => ownAiChecks.clearUsage());
  const noModelForChecks = async () => {
    const readiness = await chat.readiness(undefined, "checks");
    return !readiness.ready && readiness.reason === "no-provider";
  };
  const checkItems = createCheckItems({
    fileChecks,
    document: (documentId) => documents.get(documentId),
    makeCheck: (input) => checks.makeCheck(input),
    keepResults: createKeptResults({
      fileChecks,
      document: (documentId) => documents.get(documentId),
      makeCheck: (input) => checks.makeCheck(input),
      carryChecks: (from, to) => checks.carryChecks(from, to),
      log: adapters.log ?? silentLogger,
    }),
    canvas: (canvasId) => canvases.get(canvasId),
    checkTarget: (request, signal, keep) =>
      withWholeTableRelease(() => checks.checkTarget(request, { signal, keep })),
    noModelSetUp: noModelForChecks,
    cancel: (requestId) => checks.cancel(requestId),
    runningBuiltIn: () => checks.runningChecks(),
    ownAi: {
      check: (targetId, pairingId, again, allDocuments) =>
        ownAiChecks.check(targetId, pairingId, again, allDocuments),
      checkReply: async (turnId, pairingId) =>
        ownAiChecks.checkReply(late.replyToCheck(turnId), pairingId),
      stop: (targetId) => ownAiChecks.stop(targetId),
      stopReply: (turnId) => ownAiChecks.stopReply(turnId),
      running: () => ownAiChecks.runningChecks(),
    },
    inConversation: () => late.acpNarrowChecks,
    marksOf: (targetId) => {
      try {
        const marks = handedMarks(targetId, null);
        const at = checkTargets.peek(targetId, (fragment) =>
          checkedSentences(fragment).reduce<string | null>(
            (newest, { check }) =>
              check.state !== "checking" && (newest === null || check.checkedAt > newest)
                ? check.checkedAt
                : newest,
            null,
          ),
        );
        return { checking: marks.checking, judged: marks.judged, look: marks.needLook.length, at };
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },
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
  bind({ checkItems });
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
