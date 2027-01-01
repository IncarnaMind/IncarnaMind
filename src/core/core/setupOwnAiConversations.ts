import * as Y from "yjs";
import { mindScopeIn } from "../../shared/mindScope";
import { pendingProposals, proposalRequestOf, resolveProposals } from "../../shared/proposals";
import { silentLogger } from "../activityLog";
import { HOSTED_FLOW_SENDS, serviceOf } from "../agents";
import { createAcpNarrowChecks } from "../agents/acpNarrowCheck";
import { replyTargetId } from "../agents/askedChecks";
import { isNoteConversationClient } from "../agents/clients";
import { wireCoreConversationFilesLifecycle } from "../agents/conversationFilesLifecycle";
import { createClaudeCodeInstallController } from "../agents/installClaudeCode";
import { createNoteScopeCallbacks } from "../agents/noteSearchScope";
import { createOwnAiConversations } from "../agents/ownAiConversations";
import { isEmptyNoteForFirstWrite } from "../agents/proposals";
import { AGENT_CLIENT_IDS, type AgentClientId, MIND_CONTENT_FIELD } from "../api";
import { InvalidInputError } from "../errors";
import { LANGUAGE_NAMES } from "../language";
import { noteTranscripts } from "../meetings/oneItem";
import { withNoteCheckpoints } from "../versions/wire";
import type { Stage34 } from "./setupOwnAiChecks";

export function setupOwnAiConversations(ctx: Stage34) {
  const {
    adapters,
    agentSetup,
    agents,
    aiOutputs,
    aiUse,
    bind,
    checks,
    consent,
    content,
    conversationFiles,
    conversationFilesClear,
    db,
    documents,
    embedding,
    events,
    everInstalledOwnAi,
    filesClosing,
    fixQuoteVerifiable,
    hosted,
    hostedConsent,
    hostedNoteStatus,
    hostedTitles,
    isTickedOnlyOwnAi,
    library,
    lifetime,
    meetingFill,
    meetingNotesContext,
    minds,
    noteCheckShares,
    notesReady,
    now,
    nowMs,
    onUsageDisabled,
    ownAiChecks,
    reportClearLeftBehind,
    resolveAskScope,
    retention,
    settings,
    usageData,
    versions,
  } = ctx;
  const ownAiConversations = createOwnAiConversations({
    runner: adapters.ownAi,
    conversationFiles,
    ...(conversationFilesClear && { conversationFilesClear }),
    ...(adapters.requestTraces && { requestTraces: adapters.requestTraces }),
    ...(adapters.traceAllOwnAiPrograms && { traceAllPrograms: true }),
    db,
    sleep: ctx.sleep,
    recordAiUse: (inputs) => aiUse.recordAll(inputs),
    askable: (mindId) => agents.askable(mindId, undefined, { hosted: true }),
    allowFixQuote: ctx.allowFixQuote,
    sentenceGateFor: ctx.sentenceGateFor,
    fixQuoteVerifiable,
    allowDocumentQuote: ctx.allowDocumentQuote,
    isHostedEnabled: (pairing) =>
      consent.status("hosted-agents", serviceOf(pairing)) === "accepted",
    isHostedTakenBack: (pairing) => consent.takenBack("hosted-agents", serviceOf(pairing)),
    isTickedOnly: isTickedOnlyOwnAi,
    everInstalled: everInstalledOwnAi,
    conversationGrant: agents.conversationGrant,
    conversationLease: (pairingId, scope) => agents.conversationLease(pairingId, scope),
    ensureReachable: () => agents.ensureReachable(),
    walledCitationForCheck: (mindId, documentId) => !ctx.mayRecheckIn(mindId, documentId),
    citationsOf: (pairingId, tokens, stored, mindId) =>
      agents.citationsOf(pairingId, tokens, stored, mindId),
    stopReplyChecks: (turnIds) => {
      for (const turnId of turnIds) ownAiChecks.stopReply(turnId);
    },
    releaseReplyRetention: (turnIds) => {
      for (const turnId of turnIds) retention.release("check-result", replyTargetId(turnId));
    },
    askScope: resolveAskScope,
    folderDocumentIds: (pairingId, mindId, folderIds) => {
      const transcriptIds = new Set(noteTranscripts(db).map((each) => each.documentId));
      return agents
        .folderDocuments(pairingId, folderIds, mindId, { hosted: true })
        .filter((id) => !transcriptIds.has(id));
    },
    ...createNoteScopeCallbacks({
      db,
      readMindScope: (mindId) => content.readSettings(mindId, mindScopeIn),
      agents,
      library,
      documents: (ids) => documents.getMany(ids),
    }),
    examplesNotShared: (pairingId, mindId) => agents.examplesNotShared(pairingId, mindId),
    draftTarget: (pairingId, mindId, front, version, versionlessInsert) =>
      agents.draftTarget(pairingId, mindId, front, version, versionlessInsert),
    consented: (pairing) => hostedConsent(pairing, HOSTED_FLOW_SENDS),
    heldBack: hosted.heldBack,
    linkable: (mindId) => agents.askable(mindId).length > 0,
    onReachChange: hosted.onReachChange,
    turned(turn) {
      events.emit("agents.noteTurn", turn);
      notesReady.turned(turn);
    },
    stepsChanged: (steps) => events.emit("agents.noteTurnSteps", steps),
    drafted: (draft) => events.emit("agents.noteDraft", draft),
    moded: (conversationId, mindId) => events.emit("agents.noteMode", { conversationId, mindId }),
    modeled: (conversationId, mindId) =>
      events.emit("agents.noteModel", { conversationId, mindId }),
    changed: (conversationId) =>
      events.emit(
        "agents.noteConversationsChanged",
        conversationId === undefined ? {} : { conversationId },
      ),
    ...hostedTitles,
    noteEmpty: (mindId) =>
      minds.list().some((each) => each.id === mindId) &&
      content.peek(mindId, isEmptyNoteForFirstWrite),
    noteStatus: hostedNoteStatus,
    mindBlocks: (mindId, look) => content.peek(mindId, look),
    agentName: (pairingId) =>
      agents.settings().pairings.find((each) => each.id === pairingId)?.name ?? "Claude Code",
    agentClient: (pairingId) => {
      const client = agents.settings().pairings.find((each) => each.id === pairingId)?.client;
      return typeof client === "string" && (AGENT_CLIENT_IDS as readonly string[]).includes(client)
        ? (client as AgentClientId)
        : null;
    },
    liveMeeting: meetingNotesContext.liveMeeting,
    meetingTemplate: meetingNotesContext.meetingTemplate,
    language: () => LANGUAGE_NAMES[settings.get().language],
    authorName: () => settings.get().user.authorName,
    checksWritten: () => settings.get().user.checkAssistantWrites,
    checkThisNote: ownAiChecks.checkFromConversation,
    checkInProgress: ownAiChecks.checkInProgress,
    toJudge: checks.toJudgeOutside,
    acquireShare: noteCheckShares.acquire,
    peekShare: noteCheckShares.peek,
    checkProgress: checks.progressOutside,
    finalizeUnkept: checks.finalizeUnkeptOutside,
    newId: () => crypto.randomUUID(),
    now,
    usageEnabled: () => usageData.isSending(),
    onTurnEnded: (fields) => usageData.record({ event: "ai_request_ended", fields }),
    onCheckRun: (fields) => usageData.record({ event: "check_run", fields }),
    onMeetingNotesTurnEnd: (info) => meetingFill.recordOwnAiTurn(info),
    outputs: withNoteCheckpoints(aiOutputs, versions.saveAiCheckpoint),
    noteSnapshot: (mindId) => {
      try {
        const raw = content.storedState(mindId);
        const copy = new Y.Doc();
        try {
          Y.applyUpdate(copy, raw);
          const blocks = copy.getXmlFragment(MIND_CONTENT_FIELD);
          const isStaged = (ref: { request: string }) => {
            const made = proposalRequestOf(copy, ref.request);
            return made?.source === "outside-agent" && made.staging === true;
          };
          if (pendingProposals(blocks).some(isStaged)) {
            resolveProposals(blocks, isStaged, "accept");
            return Y.encodeStateAsUpdate(copy);
          }
          return raw;
        } finally {
          copy.destroy();
        }
      } catch {
        return null;
      }
    },
    lifetime: lifetime.signal,
    log: adapters.log ?? silentLogger,
    ...(adapters.ownAiQuietMs !== undefined && { quietMs: adapters.ownAiQuietMs }),
    ...(adapters.ownAiTellMs !== undefined && { tellMs: adapters.ownAiTellMs }),
  });
  bind({ ownAiConversations });
  onUsageDisabled.push(() => ownAiConversations.clearUsage());
  bind({ replyTurns: ownAiConversations });
  const replyToCheck = (turnId: string) => {
    const turn = ownAiConversations.turnForCheck(turnId);
    if (!turn) throw new InvalidInputError({ key: "error.agent.askRequest" });
    return turn;
  };
  bind({ replyToCheck });
  bind({ ownAiRunsOn: (mindId) => ownAiConversations.runsOn(mindId) });
  bind({
    acpNarrowChecks: createAcpNarrowChecks({
      runner: adapters.ownAi,
      db,
      agents,
      consent,
      localOnly: () => embedding.localOnly(),
      isBusy: (mindId) =>
        ownAiChecks.isRunning(mindId) ||
        ownAiConversations.runningTurns().some((turn) => turn.mindId === mindId),
      conversations: ownAiConversations,
      events,
      language: () => settings.get().language,
      everInstalled: everInstalledOwnAi,
      unfinished: (mindId) => checks.toJudgeOutside(mindId) > 0,
    }),
  });
  const invalidateClientPreflight = (client?: string | null) => {
    if (client === undefined || client === null) {
      ownAiConversations.invalidatePreflight();
      return;
    }
    if (isNoteConversationClient(client)) {
      ownAiConversations.invalidatePreflight(client);
    }
  };
  const claudeCodeInstall = createClaudeCodeInstallController({
    installer: adapters.claudeCodeInstaller,
    consent,
    localOnly: () => embedding.localOnly(),
    clients: () => agentSetup.clients(),
    onChanged: (next) => events.emit("claudeCodeInstall.changed", next),
    onClientsChanged: () => {
      ownAiConversations.invalidatePreflight("claude-code");
      events.emit("agents.changed", agents.settings());
    },
    lifetime: lifetime.signal,
    log: adapters.log ?? silentLogger,
  });
  bind({
    claudeCodeInstallLocalModeChanged: () => {
      void claudeCodeInstall.onLocalOnlyChanged();
    },
  });
  // A connection's conversations go with the connection (ADR-0034); its consent taken back only
  // stops their requests, below (#4088).
  agents.watch({
    connected: () => undefined,
    disconnected: async (pairingId, disconnectOptions) => {
      ownAiConversations.invalidatePreflight();
      await Promise.all([
        disconnectOptions?.keepConversations
          ? ownAiConversations.stopPairing(pairingId)
          : ctx.closingWork.track(ownAiConversations.forgetPairing(pairingId)),
        adapters.requestTraces?.removePairing(pairingId),
      ]);
    },
  });
  events.on("dataFlows.changed", () => {
    for (const pairing of agents.settings().pairings) {
      if (!consent.allows("hosted-agents", serviceOf(pairing))) {
        invalidateClientPreflight(pairing.client);
      }
    }
    convFilesLifecycle.onDataFlowsChanged();
    void agents.syncListening();
    events.emit("agents.changed", agents.settings());
  });
  const convFilesLifecycle = wireCoreConversationFilesLifecycle({
    enabled: conversationFilesClear !== undefined,
    clearOnDataFlows: true,
    ownAiConversations,
    agents,
    consent,
    serviceOf,
    store: adapters.conversationFilesStore,
    nowMs,
    conversationFiles,
    onClearLeftBehind: reportClearLeftBehind,
    lifetime: lifetime.signal,
    log: adapters.log,
    work: filesClosing.flows,
  });
  bind({ clearMindsFiles: convFilesLifecycle.clearMinds });
  bind({ clearFilesOnLocalMode: convFilesLifecycle.onLocalMode });
  convFilesLifecycle.resumeLocalMode(embedding.localOnly());
  ctx.startupWork.track(
    ownAiConversations
      .dropPurged()
      .catch((error: unknown) =>
        console.error("A Note's conversation couldn't be deleted:", error),
      ),
  );
  return {
    claudeCodeInstall,
    convFilesLifecycle,
    invalidateClientPreflight,
    ownAiConversations,
    replyToCheck,
  };
}

export type Stage35 = Stage34 & ReturnType<typeof setupOwnAiConversations>;
