/**
 * Conversations with the User's own command-line AI (ADR-0034, #3627, #3731): the User types a
 * request at the Note's foot or in the conversation column, IncarnaMind runs their agent in the
 * background with a grant that stands for the pairing (./askedChecks), and the conversation
 * follows the User across Notes until they start a new one or pick an earlier one from History.
 * IncarnaMind keeps each conversation's id and its own record of each request and reply; it never
 * reads the agent's transcript, and deletes both copies when the User deletes the conversation
 * from History, deletes its only Note (or every Note it touched) for good, removes the connection
 * or takes the consent back. A conversation shared with another Note stays when one of its Notes
 * is deleted for good. The agent keeps its own abilities, on the User's own settings for it:
 * what it asks before it uses one waits on the User's answer here, and what it does with them
 * shows as steps (#3653). A request typed while one runs goes into that run at once, a turn of its
 * own once the agent takes it (#3765).
 */

import { translate } from "../../shared/i18n";
import { summarizeNoteRead } from "../../shared/noteRead";
import { swallowOwnToolDescriptionRead } from "../../shared/ownToolDescriptionRead";
import type {
  OwnAiAsk,
  OwnAiClient,
  OwnAiEnd,
  OwnAiFailure,
  OwnAiModel,
  OwnAiProgress,
  OwnAiRunner,
  OwnAiStatus,
} from "../adapters";
import type { CheckNumbering } from "../answers/checks/judgedOutside";
import {
  type AgentPairing,
  type AgentToolName,
  NOTE_MODES,
  type NoteAction,
  type NoteAnswer,
  type NoteAnswered,
  type NoteCitation,
  type NoteComposedRequest,
  type NoteDoing,
  type NoteFixRequest,
  type NoteMode,
  type NoteQuestion,
  type NoteQuoteCheck,
  type NoteReadBatch,
  type NoteRequestInput,
  type NoteRequestPurpose,
  type NoteRequestStart,
  type NoteReviseProposal,
  type NoteStep,
  type NoteTurnEvent,
  type NoteTurnProblem,
  type SearchScope,
} from "../api";
import { InvalidInputError, NotFoundError, TranslatableError } from "../errors";
import { LANGUAGE_NAMES } from "../language";
import { checkRunFields, createCheckVerdictTracker } from "../ownAiUsage";
import { parseSearchScope } from "../scope";
import { aiProgramOf } from "../usageEvents";
import type { AgentReadNamedRef } from "./access";
import type {
  ConversationHears,
  ConversationRun,
  RunCall,
  SelectedInBlock,
  SingleSentenceCheckScope,
} from "./askedChecks";
import { isNoteConversationClient, isSealedCheckClient } from "./clients";
import * as convFiles from "./conversationFilesTurn";
import { waitOrAbort } from "./conversationLease";
import { handedTitleOf } from "./handedFiles";
import { flushDeferredSendNow } from "./heldEdit";
import { isNewerVersionCheckEnd, recordConversationCheckReport } from "./newerVersionCheck";
import * as activeNoteConversation from "./noteActiveConversation";
import { syncFixRequestInDb } from "./noteAskFix";
import { optionAnswerOf, recordedNoteAnswer } from "./noteAskOptions";
import * as noteAskPayload from "./noteAskPayload";
import * as noteAskPurpose from "./noteAskPurpose";
import * as noteAskRefusal from "./noteAskRefusal";
import { createNoteRequestSizing } from "./noteAskSizing";
import { CHECKING_TOOLS, createTurnChecks } from "./noteCheckShares";
import { createNoteControls } from "./noteControls";
import { createNoteModelState } from "./noteModelState";
import * as notePairingModels from "./notePairingModels";
import * as noteChoices from "./notePendingChoices";
import {
  looksLikeWholeNoteCheck,
  type OwnAiLiveMeeting,
  withMeetingTemplate,
} from "./noteRequestPrompt";
import { activeCallDoing, analysisPhaseHandler, createNoteRunSteps } from "./noteRunSteps";
import { noteStartResult, resolvePromptScope } from "./noteSearchScope";
import {
  landedSnapshotOf,
  noteChangesOf,
  recordNoteChange,
  recordProposeChangesCall,
} from "./noteTurnChanges";
import { createClientState } from "./ownAiConversations/clientState";
import {
  BEGUN,
  CONTROL,
  canRun,
  clientOf,
  isAgentTool,
  isAllowedProgressStep,
  MAX_CARET,
  MAX_QUOTE,
  MAX_WORDS,
  MODE_ANSWER_MS,
  PROBLEM_OF,
  QUIET_MS,
  STREAM_TELL_EVERY_MS,
  selectionOf,
  TELL_EVERY_MS,
  words,
} from "./ownAiConversations/constants";
import { createEndTurn } from "./ownAiConversations/endTurn";
import { createForget } from "./ownAiConversations/forget";
import { createHeldTurns } from "./ownAiConversations/heldTurns";
import { createPairingLifecycle } from "./ownAiConversations/pairingLifecycle";
import { serializeProblemDetail } from "./ownAiConversations/problemDetail";
import { tokensOfReply } from "./ownAiConversations/replyCitations";
import type {
  Held,
  Live,
  Preflighting,
  Running,
  SentMeta,
  TurnRunRecord,
} from "./ownAiConversations/runtimeTypes";
import { createStoredConversations } from "./ownAiConversations/storedConversations";
import { createStoredTurns } from "./ownAiConversations/storedTurns";
import { createTurnEvents } from "./ownAiConversations/turnEvents";
import { createTurnStart } from "./ownAiConversations/turnStart";
import type {
  ConversationRow,
  ConversationTurnGrant,
  OwnAiConversationsOptions,
  StoredProblemDetail,
  WarmLeaseEntry,
} from "./ownAiConversations/types";
import { createWarmLeases } from "./ownAiConversations/warmLeases";
import { decideOwnAiPreflight, linkReasonOf, shouldRecheckOwnAiPreflight } from "./ownAiPreflight";
import { insertTurnRow, recordTurnModel } from "./ownAiTurnPersist";
import { type ActiveCall, changedNothing, landedIn, type Taken, taking } from "./ownAiTurnState";
import { checkCameBack, lostConnection } from "./ownCheckProblems";
import type { OwnAiNoteCheck } from "./ownRun";
import { applyCallLandedUpdate, buildPreloadChecks } from "./preloadCheckTask";
import {
  attachDeliveredMeetingTranscript,
  prepareMeetingTranscriptForTurn,
} from "./preloadMeetingTranscript";
import {
  createReplyWritingController,
  endedTurnOutcome,
  hasNonWhitespace,
  isNewerVersionWriteCall,
  type PendingTurnEnd,
  trackPendingTurnEnd,
} from "./replyWriting";
import { deliveryOf, fittingRequest, type RequestPreloads } from "./requestPreloads";
import { type createRequestTraceChannel, traceError, traceQuestion } from "./requestTrace";
import { parseReviseProposal } from "./reviseProposal";
import { type RunStop, USER_STOP } from "./runStop";
import { checkTaskAtDelivery, createSentHanding, type SentRequest } from "./sentMeanwhile";
import { createConversationSessions } from "./sessionState";
import { createStartLimit, START_MS } from "./startLimit";
import { createStreamedDrafts } from "./streamedDrafts";
import { settleUnsentWriteNotes } from "./unsentWriteNotes";

export type { OwnAiLiveMeeting } from "./noteRequestPrompt";
export {
  addOwnAiReplyCitedUnits,
  addOwnAiReplyCitedVersions,
  eachOwnAiReplyCitation,
} from "./ownAiConversations/replyCitations";
export type { OwnAiConversationsOptions } from "./ownAiConversations/types";

export function createOwnAiConversations(options: OwnAiConversationsOptions) {
  /** The models each agent offers, as its last run here answered; held in memory only. */
  const listed = new Map<OwnAiClient, readonly OwnAiModel[]>();
  /** Models genuinely offered earlier in this session, so a stale selection falls back to default. */
  const previouslyOffered = new Map<OwnAiClient, Set<string>>();
  /** Programs whose installed/status preflight and model listing already succeeded once. */
  const preflightReady = new Set<OwnAiClient>();
  /** Programs whose binary changed or went missing in this session; wait for a fresh list. */
  const invalidatedClients = new Set<OwnAiClient>();
  /** Programs that were warmed at least once in this session, even if removed before the next ask. */
  const everWarm = new Set<OwnAiClient>();
  /** Programs seen installed in this session (e.g. when a Note opened), so removal reports missing. */
  const everInstalled = options.everInstalled ?? new Set<OwnAiClient>();
  const modelsChecked = new Set<OwnAiClient>();
  // The model each conversation's last run named: the User's own setting may name another than the
  // list's first, which is the agent's general default.
  const ranOn = new Map<string, string>();
  /** Latest model a run with no explicit model choice reported for each pairing. */
  const lastOwnModel = new Map<string, string>();
  /** Chosen model per existing conversation, bound to the pairing it was chosen for. */
  const chosenModels = new Map<string, noteChoices.ChosenModelEntry>();
  /** Chosen model per blank Note, keyed by mindId -> pairingId. */
  const pendingModels = new Map<string, Map<string, noteChoices.PendingModelEntry>>();
  const WARM_LEASE_IDLE_MS = options.warmLeaseIdleMs ?? 65_000;
  const warmLeases = new Map<string, WarmLeaseEntry>();
  const retiringWarms = new Map<string, Promise<void>>();
  const warmLeaseOps = createWarmLeases({
    options,
    WARM_LEASE_IDLE_MS,
    warmLeases,
    retiringWarms,
    preflightReady,
  });
  const {
    closeLeaseEntry,
    scheduleLeaseIdle,
    closeWarmLeases,
    isPrewarmableAcpClient,
    getOrCreatePrewarmLease,
    acquireWarmLease,
    checkTyped,
    closeWarm,
  } = warmLeaseOps;
  options.lifetime.addEventListener(
    "abort",
    () => {
      void closeWarmLeases();
    },
    { once: true },
  );
  const modelState = createNoteModelState({
    db: options.db,
    newId: options.newId,
    now: options.now,
    listed,
    previouslyOffered,
    invalidatedClients,
    chosenModels,
    pendingModels,
    agentClient: (pairingId) => {
      const client = options.agentClient?.(pairingId);
      return client && isNoteConversationClient(client) ? client : null;
    },
    ...(options.modeled && { modeled: options.modeled }),
  });
  const {
    offersFor,
    wasOffered,
    canChooseFor: canChooseModelFor,
    resolveExplicit: resolveExplicitModel,
    resolveStored: resolveStoredModel,
  } = modelState;
  /**
   * The permission mode the User chose by the input, by conversation: it holds for that
   * conversation only and is written nowhere, the agent's settings least (#3765, #3731).
   */
  const chosenModes = new Map<string, string>();
  /**
   * The mode a run started with none chosen named, by conversation: the User's own setting, as far
   * as IncarnaMind has seen since it started. Unknown, the input names no mode.
   */
  const ownModes = new Map<string, string>();
  /** The User's own setting as last seen for each pairing, for a blank new conversation. */
  const lastOwnMode = new Map<string, string>();
  /** A mode chosen on a blank new conversation before its first turn, keyed by mindId -> pairingId. */
  const pendingModes = new Map<string, Map<string, string>>();
  const choiceHelpers = noteChoices.createNoteChoiceHelpers({
    db: options.db,
    newId: options.newId,
    now: options.now,
    ranOn,
    lastOwnModel,
    ownModes,
    lastOwnMode,
    pendingModes,
    chosenModels,
    pendingModels,
  });
  /** The choice before the one a running request was last told, given back if it refuses that one. */
  const modeBefore = new Map<string, string | undefined>();
  /** Tells the conversation's running request of a mode chosen while it runs, by conversation. */
  const modeHears = new Map<string, (mode: string, restore?: boolean) => void>();
  /** Why the AI refused the mode chosen for a conversation, by its own code, until another is chosen. */
  const refusedModes = new Map<string, string>();
  /** Ends the wait for the running request's answer to a mode chosen now, by conversation. */
  const modeAnswers = new Map<string, () => void>();
  /** Conversations dropped back to 48,000-byte parts after seeing the program truncate one of our Tool results (#4043). */
  const fallbackPartBound = new Set<string>();
  const { db } = options;
  /** Active runs, keyed by conversationId: at most one run per conversation at a time. */
  const running = new Map<string, Running>();
  /** Turns saved in storage whose preflight checks (install, consent, sign-in) are still pending. */
  const preflighting = new Map<string, Preflighting>();
  /** Multi-candidate default-pairing discovery in flight per Note, keeping follow-ups in FIFO order. */
  const discoveringByMind = new Map<string, Promise<void>>();
  /** Per-conversation live session state shared across reads and checks (#4050). */
  const sessions = createConversationSessions();
  /** Per-conversation, per-Note sentence numbering kept across turns for as long as the conversation lives (#4057). */
  const checkNumberings = new Map<string, Map<string, CheckNumbering>>();
  let checkRunSeq = 0;
  /** By conversation, oldest first: the messages sent while one of its requests ran (#3765). */
  const held = new Map<string, Held[]>();
  /** By turn, until it ends: the window that asked, while it is open (#3901). */
  const askers = new Map<string, string>();
  /** Requests whose window that asked has closed: none is left to apply their changes (#3901). */
  const windowless = new Set<string>();
  /**
   * The requests still being checked, by the window each came from: one whose window goes
   * meanwhile is asked by none (#3901).
   */
  const askingFrom = new Set<{ clientId: string; gone: boolean }>();
  /** By conversation, the end of its last request every window was told, while none runs. */
  const lastEnded = new Map<string, NoteTurnEvent>();

  // A request left working when IncarnaMind last quit ended then, what it asked didn't run, and
  // one sent meanwhile that its AI hadn't taken never reached it.
  db.transaction(() => {
    db.run(
      "UPDATE own_ai_turns SET outcome = 'stopped', problem = COALESCE(problem, 'app-closed'), updated_at = ? WHERE outcome = 'working'",
      [options.now()],
    );
    db.run("UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ? WHERE outcome = 'waiting'", [
      options.now(),
    ]);
    db.run(
      `UPDATE own_ai_questions SET answer = 'closed', updated_at = ?
       WHERE answer IS NULL AND deleted_at IS NULL`,
      [options.now()],
    );
  });

  const drafts = createStreamedDrafts((event) => options.drafted?.(event));
  // Requests whose preflight checks still run, by conversationId (or mindId before a new one has an id).
  const checking = new Map<string, Set<AbortController>>();
  /** Conversations currently inside `forget()`: stopped runs never hand on to queued/held turns. */
  const deleting = new Map<string, number>();
  /** Deleted conversations whose files the start is removing now. */
  const purgingPending = new Set<string>();

  const { formatOrCheckTurn, syncSentRequest, parseIncoming } = createNoteRequestSizing({
    ...options,
    db,
    words,
    maxWords: MAX_WORDS,
    maxQuote: MAX_QUOTE,
  });

  const clientStateOps = createClientState({
    options,
    db,
    listed,
    preflightReady,
    invalidatedClients,
    everInstalled,
    modelsChecked,
    ranOn,
    lastOwnModel,
    chosenModels,
    pendingModels,
    modelState,
    get conversationById() {
      return conversationById;
    },
    get closeWarmLeases() {
      return closeWarmLeases;
    },
  });
  const {
    storedModelFor,
    dropStoredModelsForClient,
    dropClientState,
    invalidatePreflight,
    hostedCandidates,
    availableHostedCandidates,
    pickDefaultPairing,
    defaultPairing,
  } = clientStateOps;

  const turnEventOps = createTurnEvents({
    options,
    db,
    running,
    preflighting,
    held,
    askers,
    windowless,
    askingFrom,
    lastEnded,
    drafts,
    checking,
    pendingModes,
    pendingModels,
    get nextHeld() {
      return nextHeld;
    },
  });
  const {
    preflightEvent,
    heldIds,
    unhold,
    heldUnsent,
    toldHeld,
    tellEndAgain,
    stop,
    now,
    activeConversationIds,
    runningTurns,
    noteChanged,
    choiceWaits,
    noteDrafts,
    answer,
    windowGone,
    clearUsage,
  } = turnEventOps;

  const { endTurn } = createEndTurn({
    options,
    db,
    askers,
    windowless,
    lastEnded,
    get heldIds() {
      return heldIds;
    },
  });

  const turnStartOps = createTurnStart({
    options,
    chosenModes,
    ownModes,
    running,
    sessions,
    checkNumberings,
    askingFrom,
    askNow,
    converse,
    get heldUnsent() {
      return heldUnsent;
    },
    get endTurn() {
      return endTurn;
    },
    get toldHeld() {
      return toldHeld;
    },
  });
  const { notePromptDisclosures, checkNumberingFor, ask, resolveLiveRevise, begin } = turnStartOps;

  const heldTurnOps = createHeldTurns({
    options,
    db,
    running,
    preflighting,
    held,
    askers,
    windowless,
    formatOrCheckTurn,
    get unhold() {
      return unhold;
    },
    get toldHeld() {
      return toldHeld;
    },
    get isDeleting() {
      return isDeleting;
    },
    get conversationById() {
      return conversationById;
    },
    get heldUnsent() {
      return heldUnsent;
    },
    preflightThenBegin,
  });
  const {
    prepareQueuedTurn,
    deliverHeldToRun,
    nextHeld,
    discard,
    restoreDiscarded,
    sendNow,
    editHeld,
  } = heldTurnOps;

  const storedConversationOps = createStoredConversations({
    options,
    db,
    running,
    preflighting,
    chosenModes,
    pendingModes,
    get typing() {
      return typing;
    },
    get heldIds() {
      return heldIds;
    },
  });
  const {
    conversationById,
    saveConversationMode,
    latestConversationId,
    touchNote,
    hasEarlierTurns,
    createConversation,
    earlierReadingOf,
    modeFor,
    turns,
    turnsForMind,
    list,
    rename,
  } = storedConversationOps;

  const { unseenTurns, markSeen, mindIdOfTurn, turnForCheck, saveCheckDoc } = createStoredTurns({
    options,
    db,
    running,
    lastEnded,
    get tellEndAgain() {
      return tellEndAgain;
    },
  });

  const forgetOps = createForget({
    options,
    db,
    running,
    preflighting,
    held,
    deleting,
    fallbackPartBound,
    chosenModes,
    chosenModels,
    ownModes,
    modeBefore,
    refusedModes,
    ranOn,
    checkNumberings,
    lastEnded,
    sessions,
    get closeWarmLeases() {
      return closeWarmLeases;
    },
    get filesCleanup() {
      return filesCleanup;
    },
    get nextHeld() {
      return nextHeld;
    },
    get conversationById() {
      return conversationById;
    },
  });
  const { purged, isDeleting, forget, remove } = forgetOps;

  const { dropPurged, stopPairing, resetPairingModes, forgetPairing } = createPairingLifecycle({
    options,
    db,
    running,
    preflighting,
    held,
    purgingPending,
    choiceHelpers,
    chosenModes,
    ownModes,
    modeBefore,
    refusedModes,
    get isDeleting() {
      return isDeleting;
    },
    get purged() {
      return purged;
    },
    get forget() {
      return forget;
    },
    get heldUnsent() {
      return heldUnsent;
    },
    get toldHeld() {
      return toldHeld;
    },
    get closeWarmLeases() {
      return closeWarmLeases;
    },
    get filesCleanup() {
      return filesCleanup;
    },
    get stop() {
      return stop;
    },
  });

  async function askNow(
    input: NoteRequestInput,
    mindId: string,
    askedIn: () => string | null,
    narrow?: SingleSentenceCheckScope,
  ): Promise<NoteRequestStart> {
    if (options.lifetime.aborted) return { kind: "link" };
    const { fixInput, composedInput, quoteCheckInput, request, quote, requestFor } =
      parseIncoming(input);
    const replacingTurnId =
      input.replacingTurnId === undefined ? undefined : words(input.replacingTurnId, 200);
    const storedReplaceQuoteCheck =
      replacingTurnId && !quoteCheckInput && !fixInput && !composedInput
        ? noteAskRefusal.storedQuoteCheckOf(db, replacingTurnId, MAX_WORDS, options.log)
        : undefined;
    const effectiveQuoteCheck = quoteCheckInput ?? storedReplaceQuoteCheck;
    const caret = input.caret === undefined ? "" : words(input.caret, MAX_CARET);
    const selection = selectionOf(input.selection);
    const scope =
      input.scope === undefined ? undefined : (parseSearchScope(input.scope) ?? undefined);
    const pairingId = input.pairingId === undefined ? undefined : words(input.pairingId, 200);
    const model = input.model === undefined ? undefined : words(input.model, 100);
    const requestedConversation =
      input.conversationId === undefined
        ? undefined
        : input.conversationId === null
          ? null
          : words(input.conversationId, 200);
    if (input.intoRunning !== undefined && typeof input.intoRunning !== "boolean") {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const intoRunning = input.intoRunning === true;
    if (input.fixAsk !== undefined && typeof input.fixAsk !== "boolean") {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const fixAsk = input.fixAsk === true;
    const reviseProposal = resolveLiveRevise(mindId, parseReviseProposal(input.reviseProposal));
    const isCardFollowUp = composedInput?.kind === "card-followup" || reviseProposal !== undefined;
    const purpose = noteAskPurpose.parseNoteRequestPurpose(input.purpose);
    const purposeJson = noteAskPurpose.serializeNoteRequestPurpose(purpose);
    const requestPayloadJson = noteAskPayload.serializeRequestPayload(
      noteAskPayload.buildRequestPayload({
        fix: fixInput,
        composed: composedInput,
        fixAsk,
        reviseProposal,
        quoteCheck: effectiveQuoteCheck,
      }),
    );
    const refuseUnshared = (
      pairing: AgentPairing,
      conversationId: string,
      targetMindId: string,
      targetQuote: string,
      error: unknown,
    ): NoteRequestStart | null =>
      noteAskRefusal.refuseQuoteAsk(
        {
          db,
          now: options.now,
          newId: options.newId,
          titleOf: options.titleOf,
          touchNote,
          ...(options.changed && { changed: options.changed }),
        },
        {
          error,
          pairing,
          agent: options.agentName(pairing.id),
          client: options.agentClient?.(pairing.id) ?? clientOf(pairing) ?? undefined,
          conversationId,
          mindId: targetMindId,
          request,
          selection: targetQuote,
          purposeJson,
          requestPayloadJson,
          ...(replacingTurnId !== undefined && { replacingTurnId }),
        },
      );
    let meetingTemplate: NonNullable<OwnAiLiveMeeting["template"]> | undefined;
    if (input.mode !== undefined && !(NOTE_MODES as readonly string[]).includes(input.mode)) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const requestedMode = input.mode;
    if (model !== undefined && CONTROL.test(model)) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }

    // A Check stays its own Note's wherever it waits (#4343); another request sent into a run of
    // another Note is a follow-up about that Note, as the input says while it runs (#3731).
    const into = (
      pairing: AgentPairing,
      conversationId: string,
      runningMindId: string,
    ): NoteRequestStart => {
      const heldMindId = purpose?.kind === "check" ? mindId : runningMindId;
      if (options.lifetime.aborted || options.heldBack(pairing, heldMindId))
        return { kind: "link" };
      const targetClient = clientOf(pairing);
      if (model !== undefined && !targetClient) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const queuedModel = targetClient
        ? model !== undefined
          ? resolveExplicitModel(pairing.id, targetClient, model)
          : resolveStoredModel(heldMindId, conversationId, pairing.id, targetClient)
        : undefined;
      if (isDeleting(conversationId) || (quote !== "" && !isCardFollowUp) || selection !== null)
        return { kind: "busy", pairing };
      const turnId = options.newId();
      const at = options.now();
      // By the time the AI takes a held request, the Check it was sent during may have ended.
      const checkAtSend = options.checkInProgress?.(heldMindId);
      const noteTitle = options.titleOf(heldMindId);
      const hostCtx = {
        isMeetingNotes: noteAskPurpose.isMeetingNotesPurpose(purpose),
        meetingTemplate,
        conversationId,
      };
      let turnRequest: string;
      try {
        turnRequest = requestFor(
          pairing,
          heldMindId,
          isCardFollowUp ? "" : quote,
          "",
          hostCtx,
          storedReplaceQuoteCheck,
        );
      } catch (error) {
        const refused = refuseUnshared(
          pairing,
          conversationId,
          heldMindId,
          isCardFollowUp ? quote : "",
          error,
        );
        if (refused) return refused;
        throw error;
      }
      insertTurnRow(
        db,
        {
          id: turnId,
          conversationId,
          mindId: heldMindId,
          mindTitle: noteTitle,
          request: turnRequest,
          selection: isCardFollowUp ? quote : "",
          purposeJson,
          requestPayloadJson,
          outcome: "waiting",
          at,
        },
        touchNote,
      );
      held.set(conversationId, [
        ...(held.get(conversationId) ?? []),
        {
          turnId,
          conversationId,
          mindId: heldMindId,
          words: turnRequest,
          pairing,
          model: queuedModel,
          ...(scope && { scope }),
          ...(fixAsk && { fixAsk: true as const }),
          ...(fixInput !== null && { fix: fixInput }),
          ...(composedInput !== null && { composed: composedInput }),
          ...(effectiveQuoteCheck && { quoteCheck: effectiveQuoteCheck }),
          ...(reviseProposal && { reviseProposal }),
          ...(purpose && { purpose }),
          ...(meetingTemplate && { meetingTemplate }),
          ...(checkAtSend && { checkAtSend }),
          editors: new Set(),
        },
      ]);
      const asker = askedIn();
      if (asker !== null) askers.set(turnId, asker);
      toldHeld(conversationId);
      options.changed?.(conversationId);
      const outside = options.noteScopeOutside?.(pairing.id, mindId);
      return noteStartResult("sent", pairing, conversationId, turnId, queuedModel ?? null, outside);
    };
    const runOnMind = (id: string): Running | undefined => {
      for (const each of running.values()) {
        if (each.mindId === id) return each;
      }
      return undefined;
    };
    const heldOnMind = (id: string): Held | undefined => {
      for (const list of held.values()) {
        const first = list[0];
        if (first && first.mindId === id) return first;
      }
      return undefined;
    };
    const joinOrBusy = (
      pairing: AgentPairing,
      conversationId: string,
      targetMindId: string,
    ): NoteRequestStart => {
      if (pairingId !== undefined && pairing.id !== pairingId) {
        return { kind: "busy", pairing };
      }
      if (targetMindId !== mindId && (!intoRunning || reviseProposal !== undefined)) {
        return { kind: "busy", pairing };
      }
      return into(pairing, conversationId, targetMindId);
    };
    const livePreflight = (entry: Preflighting | undefined): Preflighting | undefined =>
      entry && (!entry.stop.signal.aborted || isDeleting(entry.conversationId)) ? entry : undefined;
    const preflightOnMind = (id: string): Preflighting | undefined => {
      for (const each of preflighting.values()) {
        if (each.mindId === id && livePreflight(each)) return each;
      }
      return undefined;
    };
    const behind = (): NoteRequestStart | null => {
      if (typeof requestedConversation === "string") {
        const onConv =
          running.get(requestedConversation) ??
          livePreflight(preflighting.get(requestedConversation));
        if (onConv) return joinOrBusy(onConv.pairing, onConv.conversationId, onConv.mindId);
        const aheadConv = held.get(requestedConversation)?.[0];
        if (aheadConv)
          return joinOrBusy(aheadConv.pairing, requestedConversation, aheadConv.mindId);
        const onMind = runOnMind(mindId) ?? preflightOnMind(mindId);
        if (onMind) return { kind: "busy", pairing: onMind.pairing };
        const aheadMind = heldOnMind(mindId);
        if (aheadMind) return { kind: "busy", pairing: aheadMind.pairing };
        return null;
      }
      if (requestedConversation === null) {
        const onMind = runOnMind(mindId) ?? preflightOnMind(mindId);
        if (onMind) {
          return intoRunning
            ? joinOrBusy(onMind.pairing, onMind.conversationId, onMind.mindId)
            : { kind: "busy", pairing: onMind.pairing };
        }
        const aheadMind = heldOnMind(mindId);
        if (aheadMind) {
          return intoRunning
            ? joinOrBusy(aheadMind.pairing, aheadMind.conversationId, aheadMind.mindId)
            : { kind: "busy", pairing: aheadMind.pairing };
        }
        return null;
      }
      const onMind = runOnMind(mindId) ?? preflightOnMind(mindId);
      if (onMind) return joinOrBusy(onMind.pairing, onMind.conversationId, onMind.mindId);
      const aheadMind = heldOnMind(mindId);
      if (aheadMind)
        return joinOrBusy(aheadMind.pairing, aheadMind.conversationId, aheadMind.mindId);
      return null;
    };
    const { runner } = options;
    if (!runner) return { kind: "link" };
    const existing =
      typeof requestedConversation === "string" ? conversationById(requestedConversation) : null;
    const askable = options.askable(mindId);
    const checkKeys = new Set<string>(
      existing?.id && existing.id !== mindId ? [existing.id, mindId] : [existing?.id ?? mindId],
    );
    const stopped = new AbortController();
    const registerCheckKey = (key: string) => {
      checkKeys.add(key);
      const set = checking.get(key) ?? new Set<AbortController>();
      checking.set(key, set.add(stopped));
    };
    const releaseCheckKeys = () => {
      for (const key of checkKeys) {
        const set = checking.get(key);
        set?.delete(stopped);
        if (set?.size === 0) checking.delete(key);
      }
    };
    const startStoppedTurn = (resolvedPairing: AgentPairing | undefined): NoteRequestStart => {
      const targetPairing =
        resolvedPairing ??
        (existing ? askable.find((each) => each.id === existing.pairing_id) : undefined) ??
        hostedCandidates(askable)[0] ??
        askable[0];
      if (!targetPairing || options.lifetime.aborted) return { kind: "link" };
      let conversation: ConversationRow;
      if (requestedConversation === null) {
        conversation = createConversation(mindId, targetPairing.id);
      } else if (typeof requestedConversation === "string") {
        conversation =
          conversationById(requestedConversation) ?? createConversation(mindId, targetPairing.id);
      } else {
        const latestId = latestConversationId(mindId, targetPairing.id);
        conversation =
          (latestId && conversationById(latestId)) || createConversation(mindId, targetPairing.id);
      }
      if (requestedConversation === null || !hasEarlierTurns(conversation.id, "")) {
        modelState.movePending(mindId, conversation.id, targetPairing.id);
      }
      const turnId = options.newId();
      const at = options.now();
      const noteTitle = options.titleOf(mindId);
      let stoppedWords: string;
      try {
        stoppedWords = requestFor(
          targetPairing,
          mindId,
          isCardFollowUp ? "" : quote,
          caret,
          {
            isMeetingNotes: noteAskPurpose.isMeetingNotesPurpose(purpose),
            meetingTemplate,
            conversationId: conversation.id,
          },
          storedReplaceQuoteCheck,
        );
      } catch (error) {
        const refused = refuseUnshared(targetPairing, conversation.id, mindId, quote, error);
        if (refused) return refused;
        throw error;
      }
      insertTurnRow(
        db,
        {
          id: turnId,
          conversationId: conversation.id,
          mindId,
          mindTitle: noteTitle,
          request: stoppedWords,
          selection: quote,
          purposeJson,
          requestPayloadJson,
          outcome: "working",
          at,
        },
        touchNote,
      );
      const asker = askedIn();
      if (asker !== null) askers.set(turnId, asker);
      endTurn(
        { conversationId: conversation.id, mindId, pairingId: targetPairing.id, turnId },
        { state: "stopped", problem: null },
        {},
        (options.usageEnabled?.() ?? true)
          ? {
              program: aiProgramOf(targetPairing.client),
              startedAt: at,
              wroteNote: false,
              madeNote: false,
              carriedCitations: false,
            }
          : undefined,
        undefined,
        undefined,
        !running.has(conversation.id),
      );
      return {
        kind: "started",
        pairing: targetPairing,
        conversationId: conversation.id,
        turnId,
        model: null,
      };
    };

    for (const key of checkKeys) registerCheckKey(key);
    while (discoveringByMind.has(mindId)) {
      await discoveringByMind.get(mindId);
      if (stopped.signal.aborted) {
        releaseCheckKeys();
        return startStoppedTurn(undefined);
      }
    }
    if (purpose && noteAskPurpose.isMeetingNotesPurpose(purpose)) {
      meetingTemplate = (await options.meetingTemplate?.(mindId, purpose)) ?? undefined;
      if (stopped.signal.aborted) {
        releaseCheckKeys();
        return startStoppedTurn(undefined);
      }
    }
    const already = behind();
    if (already) {
      releaseCheckKeys();
      return already;
    }

    let verifiedInstalled: boolean | null = null;
    let verifiedFresh = false;
    let pairing: AgentPairing | undefined;
    let discoveryDone: PromiseWithResolvers<void> | null = null;
    const finishDiscovery = () => {
      if (!discoveryDone) return;
      const done = discoveryDone;
      discoveryDone = null;
      if (discoveringByMind.get(mindId) === done.promise) discoveringByMind.delete(mindId);
      done.resolve();
    };
    try {
      if (existing) {
        pairing = askable.find(
          (each) =>
            each.id === existing.pairing_id &&
            (pairingId === undefined || each.id === pairingId) &&
            canRun(each),
        );
      } else if (pairingId !== undefined) {
        pairing = askable.find((each) => each.id === pairingId && canRun(each));
      } else {
        const candidates = hostedCandidates(askable);
        if (candidates.length <= 1) {
          pairing = candidates[0];
        } else {
          discoveryDone = Promise.withResolvers<void>();
          discoveringByMind.set(mindId, discoveryDone.promise);
          const picked = await pickDefaultPairing(askable);
          if (picked) {
            pairing = picked.pairing;
            verifiedInstalled = true;
            verifiedFresh = picked.verifiedFresh;
          } else {
            pairing = candidates[0];
            if (pairing) verifiedInstalled = false;
          }
        }
      }
    } catch (error) {
      finishDiscovery();
      releaseCheckKeys();
      if (stopped.signal.aborted) return startStoppedTurn(pairing);
      throw error;
    }
    if (stopped.signal.aborted) {
      finishDiscovery();
      releaseCheckKeys();
      return startStoppedTurn(pairing);
    }
    const client = pairing ? clientOf(pairing) : null;
    if (!pairing || !client) {
      finishDiscovery();
      releaseCheckKeys();
      // Write notes for its chosen AI while no AI can be asked here: the press says why, as the
      // Note's foot does, rather than naming the AI as gone (#4319).
      const noneToAsk = askable.length === 0 && noteAskPurpose.isMeetingNotesPurpose(purpose);
      if (pairingId !== undefined && !noneToAsk && !askable.some((each) => each.id === pairingId)) {
        const connected = options.askable(null).some((each) => each.id === pairingId);
        const named = db.get<{ name: string; client: string | null }>(
          "SELECT name, client FROM agent_pairings WHERE id = ?",
          [pairingId],
        );
        const rawName = named?.name.trim() ?? "";
        const agent =
          rawName === ""
            ? null
            : named?.client === "codex" &&
                /^(?:ChatGPT(?:\s+\d+)?|ChatGPT app and Codex|ChatGPT 应用和 Codex)$/u.test(rawName)
              ? "Codex"
              : rawName;
        if (agent !== null) {
          throw new NotFoundError({
            key: connected ? "error.agent.cantAskNamed" : "error.agent.notConnectedNamed",
            values: { agent },
          });
        }
        throw new NotFoundError({
          key: connected ? "error.agent.cantAsk" : "error.agent.notConnected",
        });
      }
      return { kind: "link" };
    }
    if (
      model !== undefined &&
      !offersFor(pairing.id, client, model) &&
      !wasOffered(client, model)
    ) {
      finishDiscovery();
      releaseCheckKeys();
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }

    // Resolve or create the conversation and persist the turn synchronously before any preflight,
    // so queued follow-ups and reloads during preflight attach to the real stored conversation.
    let conversation: ConversationRow;
    if (requestedConversation === null) {
      conversation = createConversation(mindId, pairing.id);
    } else if (typeof requestedConversation === "string") {
      conversation = existing ?? createConversation(mindId, pairing.id);
    } else {
      const latestId = latestConversationId(mindId, pairing.id);
      conversation =
        (latestId && conversationById(latestId)) || createConversation(mindId, pairing.id);
    }
    const activeOnConv =
      running.get(conversation.id) ?? livePreflight(preflighting.get(conversation.id));
    if (activeOnConv) {
      finishDiscovery();
      releaseCheckKeys();
      return joinOrBusy(activeOnConv.pairing, activeOnConv.conversationId, activeOnConv.mindId);
    }
    const heldOnConv = held.get(conversation.id)?.[0];
    if (heldOnConv) {
      finishDiscovery();
      releaseCheckKeys();
      return joinOrBusy(heldOnConv.pairing, conversation.id, heldOnConv.mindId);
    }
    const activeOnMind = runOnMind(mindId) ?? preflightOnMind(mindId);
    if (activeOnMind) {
      finishDiscovery();
      releaseCheckKeys();
      return { kind: "busy", pairing: activeOnMind.pairing };
    }
    const waitingOnMind = heldOnMind(mindId);
    if (waitingOnMind) {
      finishDiscovery();
      releaseCheckKeys();
      return { kind: "busy", pairing: waitingOnMind.pairing };
    }

    const picksAtAsk = options.runner?.choosesModes(client) === true;
    const offeredAtAsk = picksAtAsk ? (options.runner?.offeredModes?.(client) ?? NOTE_MODES) : [];
    const savedConvMode =
      picksAtAsk &&
      conversation.chosen_mode &&
      offeredAtAsk.includes(conversation.chosen_mode as NoteMode)
        ? conversation.chosen_mode
        : undefined;
    const blank = requestedConversation === null || !hasEarlierTurns(conversation.id, "");
    const pending = requestedMode ?? pendingModes.get(mindId)?.get(pairing.id);
    if (blank) {
      if (pending !== undefined && !chosenModes.has(conversation.id)) {
        chosenModes.set(conversation.id, pending);
        saveConversationMode(conversation.id, pending);
      }
      noteChoices.setPendingByMind(pendingModes, mindId, pairing.id, null);
      modelState.movePending(mindId, conversation.id, pairing.id);
    } else if (savedConvMode !== undefined && !chosenModes.has(conversation.id)) {
      chosenModes.set(conversation.id, savedConvMode);
    }

    const turnId = options.newId();
    const at = options.now();
    const noteTitle = options.titleOf(mindId);
    let turnRequest: string;
    try {
      turnRequest = requestFor(
        pairing,
        mindId,
        isCardFollowUp ? "" : quote,
        caret,
        {
          isMeetingNotes: noteAskPurpose.isMeetingNotesPurpose(purpose),
          meetingTemplate,
          conversationId: conversation.id,
        },
        storedReplaceQuoteCheck,
      );
    } catch (error) {
      finishDiscovery();
      releaseCheckKeys();
      const refused = refuseUnshared(pairing, conversation.id, mindId, quote, error);
      if (refused) return refused;
      throw error;
    }
    insertTurnRow(
      db,
      {
        id: turnId,
        conversationId: conversation.id,
        mindId,
        mindTitle: noteTitle,
        request: turnRequest,
        selection: quote,
        purposeJson,
        requestPayloadJson,
        outcome: "working",
        at,
      },
      touchNote,
    );
    const initialAsker = askedIn();
    if (initialAsker !== null) askers.set(turnId, initialAsker);
    if (!checkKeys.has(conversation.id)) registerCheckKey(conversation.id);

    return preflightThenBegin({
      runner,
      pairing,
      client,
      mindId,
      conversation,
      turnId,
      at,
      stopped,
      askedIn,
      opened: finishDiscovery,
      settled: releaseCheckKeys,
      verifiedInstalled,
      verifiedFresh,
      model,
      storedModel: () =>
        resolveStoredModel(
          mindId,
          blank && !chosenModels.has(conversation.id) ? null : conversation.id,
          pairing.id,
          client,
        ),
      blank,
      turnRequest,
      quote,
      caret,
      selection,
      scope,
      fixAsk,
      fixInput,
      composedInput,
      effectiveQuoteCheck,
      reviseProposal,
      purpose,
      narrow,
    });
  }

  /**
   * The checks every request passes before its run begins, a held one too (#4213): the program is
   * there, consented to, ready and new enough; then the run. Stopped, refused or failed here, the
   * request is told so and what waits behind it is kept as never sent.
   */
  async function preflightThenBegin(start: {
    runner: OwnAiRunner;
    pairing: AgentPairing;
    client: OwnAiClient;
    mindId: string;
    conversation: ConversationRow;
    turnId: string;
    at: string;
    stopped: AbortController;
    askedIn: () => string | null;
    opened: () => void;
    settled: () => void;
    verifiedInstalled: boolean | null;
    verifiedFresh: boolean;
    model: string | undefined;
    storedModel: () => string | undefined;
    blank: boolean;
    turnRequest: string;
    quote: string;
    caret: string;
    selection: SelectedInBlock[] | null;
    scope: SearchScope | undefined;
    fixAsk: boolean;
    fixInput: NoteFixRequest | null;
    composedInput: NoteComposedRequest | null;
    effectiveQuoteCheck: NoteQuoteCheck | undefined;
    reviseProposal: NoteReviseProposal | undefined;
    purpose: NoteRequestPurpose | undefined;
    narrow?: SingleSentenceCheckScope;
    checkAtSend?: OwnAiNoteCheck;
    /** Started from the queue, with no window waiting to hand it over by its link. */
    fromQueue?: true;
  }): Promise<NoteRequestStart> {
    const { runner, pairing, client, mindId, conversation, turnId, at, stopped, askedIn } = start;
    const { opened, settled, verifiedInstalled, verifiedFresh, model, storedModel, blank } = start;
    const { turnRequest, quote, caret, selection, scope, fixAsk, fixInput, composedInput } = start;
    const { effectiveQuoteCheck, reviseProposal, purpose, narrow, checkAtSend } = start;
    const done = Promise.withResolvers<void>();
    const preflight: Preflighting = {
      pairing,
      conversationId: conversation.id,
      mindId,
      turnId,
      startedAt: at,
      stop: stopped,
      ended: done.promise,
    };
    preflighting.set(conversation.id, preflight);
    opened();
    if (!options.lifetime.aborted) {
      try {
        options.turned(preflightEvent(preflight));
      } catch (error) {
        options.log.warn("agents.ownAiConversation.eventFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      options.changed?.(conversation.id);
    }

    let preflightSettled = false;
    const failPreflight = (
      problem: NoteTurnProblem | null,
      versions?: { found: string; lowest: string },
    ): boolean => {
      if (preflightSettled) return false;
      preflightSettled = true;
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      if (options.lifetime.aborted) {
        held.delete(conversation.id);
        askers.delete(turnId);
        windowless.delete(turnId);
        return false;
      }
      const askedBy = askedIn();
      askers.delete(turnId);
      windowless.delete(turnId);
      let hadQueued = false;
      try {
        hadQueued = heldUnsent(conversation.id);
        const pairingClient = options.agentClient?.(pairing.id) ?? client;
        const problemDetail: StoredProblemDetail | null =
          problem !== null
            ? {
                agent: options.agentName(pairing.id),
                client: pairingClient,
                ...(versions && { versions }),
              }
            : null;
        const now = options.now();
        db.run(
          `UPDATE own_ai_turns
           SET outcome = 'unsent', problem = ?, problem_detail = ?,
               seen_at = COALESCE(seen_at, ?), updated_at = ?
           WHERE id = ? AND deleted_at IS NULL`,
          [
            problem,
            serializeProblemDetail(problemDetail),
            problem === null ? now : null,
            now,
            turnId,
          ],
        );
        if (problem !== null || !start.fromQueue)
          settleUnsentWriteNotes(db, { turnId, refused: problem !== null, at: now });
      } finally {
        tellEndAgain(
          preflightEvent(preflight, {
            state: problem !== null ? "failed" : "stopped",
            problem,
            ...(versions && { versions }),
            held: heldIds(conversation.id),
            askedIn: askedBy,
          }),
        );
        options.changed?.(conversation.id);
      }
      return hadQueued;
    };

    const stopPreflight = (): NoteRequestStart => {
      if (options.lifetime.aborted) {
        failPreflight(null);
        return { kind: "link" };
      }
      preflightSettled = true;
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      if (askedIn() === null) askers.delete(turnId);
      const idle = !running.has(conversation.id) && !preflighting.has(conversation.id);
      endTurn(
        { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId },
        { state: "stopped", problem: null },
        { startedAt: at },
        (options.usageEnabled?.() ?? true)
          ? {
              program: aiProgramOf(pairing.client),
              startedAt: at,
              wroteNote: false,
              madeNote: false,
              carriedCitations: false,
            }
          : undefined,
        undefined,
        undefined,
        idle,
      );
      if (idle) nextHeld(conversation.id);
      else toldHeld(conversation.id);
      return { kind: "started", pairing, conversationId: conversation.id, turnId, model: null };
    };

    let explicitModel: string | undefined;
    let status: OwnAiStatus = { kind: "ready" };
    let reachable = true;
    let reachChecked = false;
    let wasWarm = false;
    const ensureSocket = async (): Promise<boolean> => {
      if (reachChecked) return reachable;
      reachChecked = true;
      if (!options.ensureReachable) return true;
      try {
        await options.ensureReachable();
      } catch (error) {
        if (!options.lifetime.aborted && !stopped.signal.aborted) {
          options.log.warn("agents.ownAiConversation.socketUnreachable", {
            path: "note",
            problem:
              error instanceof TranslatableError ? (error.wording?.key ?? "unknown") : "unknown",
            error: error instanceof Error ? error.name : "unknown",
          });
        }
        reachable = false;
      }
      return reachable;
    };
    const checkStatusWithOptionalWarm = async (
      activeRunner: OwnAiRunner,
      resolvedPairing: AgentPairing,
      resolvedClient: OwnAiClient,
    ): Promise<OwnAiStatus> => {
      let prewarm: ReturnType<typeof getOrCreatePrewarmLease> = null;
      const prewarmAbort = new AbortController();
      const abortPrewarm = () => prewarmAbort.abort();
      stopped.signal.addEventListener("abort", abortPrewarm, { once: true });
      options.lifetime.addEventListener("abort", abortPrewarm, { once: true });
      const offReach = options.onReachChange(() => {
        if (options.heldBack(resolvedPairing, mindId) !== null) prewarmAbort.abort();
      });
      try {
        if (
          stopped.signal.aborted ||
          options.lifetime.aborted ||
          options.heldBack(resolvedPairing, mindId) !== null
        ) {
          prewarmAbort.abort();
        }
        if (
          !prewarmAbort.signal.aborted &&
          isPrewarmableAcpClient(resolvedClient) &&
          options.conversationLease &&
          (await ensureSocket())
        ) {
          if (stopped.signal.aborted || prewarmAbort.signal.aborted) return { kind: "ready" };
          prewarm = getOrCreatePrewarmLease(
            resolvedPairing.id,
            resolvedClient,
            conversation.id,
            mindId,
          );
        }
        const warmArg =
          prewarm !== null
            ? {
                ...prewarm.warm,
                conversationKey: conversation.id,
                signal: prewarmAbort.signal,
              }
            : undefined;
        const checked = await activeRunner.status(resolvedClient, warmArg);
        if (
          (checked.kind !== "ready" ||
            stopped.signal.aborted ||
            prewarmAbort.signal.aborted ||
            options.heldBack(resolvedPairing, mindId) !== null) &&
          prewarm !== null &&
          !prewarm.entry.inUse
        ) {
          await closeLeaseEntry(prewarm.entry);
          const hasOtherLiveForConversation =
            running.has(conversation.id) ||
            [...warmLeases.values()].some((entry) => entry.conversationId === conversation.id);
          if (!hasOtherLiveForConversation) {
            await activeRunner.closeWarm?.(resolvedClient, conversation.id)?.catch(() => undefined);
          }
        }
        return checked;
      } finally {
        offReach();
        stopped.signal.removeEventListener("abort", abortPrewarm);
        options.lifetime.removeEventListener("abort", abortPrewarm);
      }
    };
    const problemPreflight = (
      problem: NoteTurnProblem,
      versions?: { found: string; lowest: string },
    ): NoteRequestStart => {
      const hadQueued = failPreflight(problem, versions);
      return {
        kind: "problem",
        pairing,
        problem,
        conversationId: conversation.id,
        turnId,
        ...(hadQueued && { hadQueued: true }),
        ...(versions && { versions }),
      };
    };
    /**
     * Goes by the link, where the AI's own app takes it. A press of Write notes that no AI can be
     * asked about by its link stays with its reason instead, so it never ends in silence (#4319).
     */
    const handOver = (reason: NoteTurnProblem): NoteRequestStart => {
      if (noteAskPurpose.isMeetingNotesPurpose(purpose) && options.linkable?.(mindId) === false) {
        return problemPreflight(reason);
      }
      failPreflight(null);
      return { kind: "link" };
    };
    const wasPreviouslyKnown = () =>
      everInstalled.has(client) ||
      everWarm.has(client) ||
      wasWarm ||
      options.isTickedOnly?.(pairing) === true;
    try {
      // Nothing of the User's agent is started, its `--version` included, before the consent.
      if (!preflightReady.has(client)) {
        const installed =
          verifiedInstalled !== null ? verifiedInstalled : await runner.installed(client);
        if (stopped.signal.aborted) return stopPreflight();
        const installDecision = decideOwnAiPreflight({
          installed,
          wasPreviouslyKnown: wasPreviouslyKnown(),
          mode: "ask",
        });
        if (installDecision.kind === "problem") {
          return problemPreflight(installDecision.problem, installDecision.versions);
        }
        if (installDecision.kind === "link") return handOver("missing");
        everInstalled.add(client);
        explicitModel = resolveExplicitModel(pairing.id, client, model);
        if (!(await options.consented(pairing))) {
          if (stopped.signal.aborted) return stopPreflight();
          return handOver("declined");
        }
        if (stopped.signal.aborted) return stopPreflight();
        status = await checkStatusWithOptionalWarm(runner, pairing, client);
        if (stopped.signal.aborted) return stopPreflight();
        if (status.kind === "ready") {
          preflightReady.add(client);
          everWarm.add(client);
        }
      } else {
        wasWarm = true;
        if (runner.preflightFresh && !verifiedFresh) {
          const fresh = await runner.preflightFresh(client);
          if (stopped.signal.aborted) return stopPreflight();
          if (!fresh) {
            const stillInstalled = await runner.installed(client);
            dropClientState(client, { replaced: stillInstalled, invalidated: true });
            if (stopped.signal.aborted) return stopPreflight();
            const installDecision = decideOwnAiPreflight({
              installed: stillInstalled,
              wasPreviouslyKnown: true,
              mode: "ask",
            });
            if (installDecision.kind === "problem") {
              return problemPreflight(installDecision.problem, installDecision.versions);
            }
            explicitModel = resolveExplicitModel(pairing.id, client, model);
            if (!(await options.consented(pairing))) {
              if (stopped.signal.aborted) return stopPreflight();
              return handOver("declined");
            }
            if (stopped.signal.aborted) return stopPreflight();
            status = await checkStatusWithOptionalWarm(runner, pairing, client);
            if (stopped.signal.aborted) return stopPreflight();
            if (status.kind === "ready") {
              preflightReady.add(client);
              everWarm.add(client);
            }
          } else {
            explicitModel = resolveExplicitModel(pairing.id, client, model);
            if (!(await options.consented(pairing))) {
              if (stopped.signal.aborted) return stopPreflight();
              return handOver("declined");
            }
            if (stopped.signal.aborted) return stopPreflight();
            status = { kind: "ready" };
          }
        } else {
          explicitModel = resolveExplicitModel(pairing.id, client, model);
          if (!(await options.consented(pairing))) {
            if (stopped.signal.aborted) return stopPreflight();
            return handOver("declined");
          }
          if (stopped.signal.aborted) return stopPreflight();
          status = { kind: "ready" };
        }
      }
      if (status.kind === "ready") {
        await ensureSocket();
        if (stopped.signal.aborted) return stopPreflight();
      }
      const stillInstalled = status.kind === "missing" ? await runner.installed(client) : true;
      if (stopped.signal.aborted) return stopPreflight();
      const statusDecision = decideOwnAiPreflight({
        installed: true,
        stillInstalled,
        wasPreviouslyKnown: wasPreviouslyKnown(),
        status,
        mode: "ask",
      });
      if (statusDecision.kind === "problem") {
        return problemPreflight(statusDecision.problem, statusDecision.versions);
      }
      if (options.lifetime.aborted) {
        failPreflight(null);
        return { kind: "link" };
      }
      if (statusDecision.kind === "link") return handOver(linkReasonOf(status));
      if (!reachable) return handOver("unreachable");
      const notHere = options.heldBack(pairing, mindId);
      if (notHere) return handOver(notHere);
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      if (stopped.signal.aborted) return stopPreflight();
      if (askedIn() === null) askers.delete(turnId);
      const effectiveModel = model !== undefined ? explicitModel : storedModel();
      if (blank) {
        modelState.syncBlankOnBegin(
          mindId,
          conversation.id,
          pairing.id,
          client,
          model,
          effectiveModel,
        );
      }
      const liveRevise = resolveLiveRevise(mindId, reviseProposal);
      const run = begin({
        mindId,
        pairing,
        turnId,
        conversation,
        request: turnRequest,
        quote,
        caret,
        selection,
        model: effectiveModel,
        ...(scope && { scope }),
        ...(fixAsk && { fixAsk: true as const }),
        ...(fixInput !== null && { fix: fixInput }),
        ...(composedInput !== null && { composed: composedInput }),
        ...(effectiveQuoteCheck && { quoteCheck: effectiveQuoteCheck }),
        ...(liveRevise && { reviseProposal: liveRevise }),
        ...(purpose && { purpose }),
        ...(narrow && { narrow }),
        ...(checkAtSend && { checkAtSend }),
      });
      if (stopped.signal.aborted) run.stop.abort();
      else
        flushDeferredSendNow(held.get(conversation.id) ?? [], (each) => {
          try {
            deliverHeldToRun(conversation.id, each, run);
          } catch (error) {
            delete each.sendNowOnStart;
            toldHeld(conversation.id);
            options.log.warn("agents.ownAiConversation.deferredSendNowFailed", {
              turnId: each.turnId,
              error: error instanceof Error ? error.name : "unknown",
            });
          }
        });
      options.changed?.(conversation.id);
      const outside = options.noteScopeOutside?.(pairing.id, mindId);
      return noteStartResult(
        "started",
        pairing,
        conversation.id,
        turnId,
        effectiveModel ?? null,
        outside,
      );
    } catch (error) {
      if (stopped.signal.aborted) return stopPreflight();
      failPreflight("failed");
      throw error;
    } finally {
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      settled();
      done.resolve();
    }
  }

  async function converse(turn: {
    mindId: string;
    pairing: AgentPairing;
    turnId: string;
    conversation: ConversationRow;
    request: string;
    quote: string;
    caret: string;
    selection: SelectedInBlock[] | null;
    model: string | undefined;
    scope?: SearchScope;
    fixAsk?: true;
    fix?: NoteFixRequest;
    composed?: NoteComposedRequest;
    quoteCheck?: NoteQuoteCheck;
    reviseProposal?: NoteReviseProposal;
    purpose?: NoteRequestPurpose;
    narrow?: SingleSentenceCheckScope;
    checkAtSend: OwnAiNoteCheck | undefined;
    stop: RunStop;
    live: Live;
    trace: ReturnType<typeof createRequestTraceChannel> | undefined;
  }): Promise<void> {
    const { mindId, pairing, turnId, conversation, stop, trace } = turn;
    // `ask` runs only a pairing it has a client for.
    const client = clientOf(pairing) ?? "claude-code";
    const signal = AbortSignal.any([options.lifetime, stop.signal]);
    const checkRunPrefix = `conv-${++checkRunSeq}:`;
    const newTurnChecks = () =>
      createTurnChecks({
        acquireShare: options.acquireShare,
        peekShare: options.peekShare,
        numberingFor: (targetMindId) => checkNumberingFor(conversation.id, targetMindId),
        checkProgress: options.checkProgress,
        finalizeUnkept: options.finalizeUnkept,
        log: options.log,
      });
    const callStop = new AbortController();
    const callSignal = AbortSignal.any([signal, callStop.signal]);
    // The request its AI works on now: the first, then each sent meanwhile as its AI takes it; none
    // between a request's end and the taking of the next (#3765). Widened with `as`, as this and
    // `lastEnd` change in the callbacks below, which the compiler's narrowing doesn't follow.
    const initial = turn.live.usage();
    let latest = taking(turnId, initial.startedAt, initial.tracked, newTurnChecks(), turn.scope);
    latest.checkAtSend = turn.checkAtSend;
    if (turn.purpose?.kind === "check") latest.checked = false;
    let current = latest as Taken | null;
    // Sent meanwhile and not yet taken, oldest first, and how the run sends one to its AI; fix
    // requests store their structured `fix` and format strictly at delivery (#4059).
    const sent: (SentRequest & { words: string } & convFiles.SentFilesEntry & SentMeta)[] = [];
    const formatSentAtDelivery = (entry: (typeof sent)[number]) => {
      const wordsNow = syncSentRequest(entry, pairing, mindId, conversation.id, {
        isMeetingNotes: noteAskPurpose.isMeetingNotesPurpose(entry.purpose),
        meetingTemplate: entry.meetingTemplate,
        conversationId: conversation.id,
      });
      entry.words = wordsNow;
      // About the whole Note, as the record keeps it: the selection was the first request's.
      const meeting = withMeetingTemplate(
        options.liveMeeting?.(mindId, noteAskPurpose.isMeetingNotesPurpose(entry.purpose)) ?? null,
        entry.meetingTemplate,
      );
      const s = resolvePromptScope(options, pairing.id, mindId, grant, false, false);
      notePromptDisclosures(conversation.id, meeting, s.disclosureParts);
      return (checkTask: string | undefined) =>
        convFiles.conversationPrompt(
          options.conversationFiles,
          options.titleOf(mindId),
          mindId,
          wordsNow,
          "",
          "",
          meeting,
          options.language?.() ?? null,
          options.checksWritten?.() ?? false,
          null,
          options.noteEmpty?.(mindId) ?? false,
          isSealedCheckClient(client),
          checkTask,
          s.searchScope,
          convFiles.sentFilesPromptOpts(options, conversation.id, entry, pairing.id, mindId),
          entry.purpose?.kind === "check",
        );
    };
    const filesHooks = options.conversationFiles;
    const turnFiles = convFiles.createTurnFilesSession(options, conversation.id, pairing.id, turn);
    const handing = createSentHanding<(typeof sent)[number]>({
      sent,
      client,
      prepare: formatSentAtDelivery,
      canSend: (entry) => {
        const prepared = prepareQueuedTurn(conversation.id, entry, pairing, false);
        if (!prepared.ok) {
          turn.live.told();
          return false;
        }
        if (prepared.words !== entry.words) {
          syncFixRequestInDb(db, options.now, entry.turnId, entry.words, prepared.words, true);
          entry.words = prepared.words;
        }
        return true;
      },
      deliverCheck: () => grant.deliverPreloadedCheckTask,
      drawsChecks: () => !isSealedCheckClient(client) && !(options.noteEmpty?.(mindId) ?? false),
      drawCheck: async (again) => (await grant.prepareCheckTask?.(again)) ?? null,
      goesHere: (entry) => entry.mindId === mindId && turnFiles.sameScope(entry),
      ...convFiles.sentFilesHooks(filesHooks, conversation.id, pairing.id, turnFiles.sameScope),
      log: options.log,
    });
    // What a change in the Note is held to and named by, as the grant reads it at each call: the
    // request its AI works on, which `take` moves on to one sent meanwhile, about the whole Note.
    const liveInitialRevise = resolveLiveRevise(mindId, turn.reviseProposal);
    const front: ConversationRun["front"] = {
      mindId,
      selection: turn.selection,
      words: turn.request,
      folder: null,
      ...(turn.fixAsk && { fixAsk: true as const }),
      ...(turn.purpose && { purpose: turn.purpose }),
      ...(noteAskPurpose.isMeetingNotesPurpose(turn.purpose) && { meetingNotes: true as const }),
      ...(liveInitialRevise && { reviseProposal: liveInitialRevise }),
    };
    let lastEnd = null as NoteTurnEvent | null;
    let lost: NoteTurnProblem | null = null;
    let answeredOn: string | null = null;
    const runSteps = createNoteRunSteps();
    // The agent's own steps by their call's id (with the turn they started in), what it asks that
    // waits on the User, its mode, and the latest text it read that the User didn't write (#3653).
    const ownSteps = new Map<string, { step: Extract<NoteStep, { kind: "own" }>; of: Taken }>();
    const waitingOn = new Map<
      string,
      {
        id: string;
        asked: OwnAiAsk;
        step: Extract<NoteStep, { kind: "own" }>;
        give(answer: NoteAnswer): void;
      }
    >();
    // Its answers are the AI's own.
    const questionOf = ({ id, asked }: { id: string; asked: OwnAiAsk }): NoteQuestion => {
      const forRequest = asked.forRequest ?? [];
      if (asked.options && asked.options.length > 0) {
        return {
          id,
          action: asked.action,
          answers: asked.options.map((each) => optionAnswerOf(each.id)),
          options: asked.options,
          suggested: [],
          forRequest: [],
        };
      }
      return {
        id,
        action: asked.action,
        answers: [
          "deny",
          ...(asked.suggested.length > 0 ? (["suggested"] as const) : []),
          ...(forRequest.length > 0 ? (["request"] as const) : []),
          "once",
        ],
        suggested: asked.suggested,
        forRequest,
      };
    };
    let mode: string | null = null;
    let modeNew = false;
    // The mode the run was started in, none for the User's own, and whether it has named its mode.
    let startedIn: string | undefined;
    let firstMode = true;
    // Claude Code keeps the system prompt a conversation began with: one begun before an update
    // that changed these instructions begins anew, once (#3653, #3847).
    const renewed = conversation.renewed === 1;
    // That, or a new conversation the User started that no request has begun with the AI (#3765),
    // stays so until Claude Code has begun the new session: a request stopped or failed before
    // that (a Stop as it starts, an update it needs) leaves it to the next request, which then
    // resumes no session Claude Code never kept.
    let unbegun = renewed || conversation.anew === 1;
    const begun = () => {
      if (!unbegun) return;
      unbegun = false;
      try {
        db.run(
          "UPDATE own_ai_conversations SET renewed = 0, anew = 0, updated_at = ? WHERE id = ?",
          [options.now(), conversation.id],
        );
      } catch (error) {
        options.log.warn("agents.ownAiConversation.begunNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    let fresh = false;
    let sessionStartTurnId: string | null = unbegun ? turnId : null;
    const safeFinalizeReading = (of: Taken, writingNow = false) =>
      convFiles.safeFinalizeTurnReading(options, pairing.id, mindId, {
        turnId: of.turnId,
        scope: of.scope,
        compacted: of.compacted,
        wroteNote:
          writingNow ||
          of.wroteNote ||
          of.applied.length > 0 ||
          of.waiting.size > 0 ||
          of.made.length > 0,
        tracker: of.tracker,
        earlier: () => earlierReadingOf(conversation.id, of.turnId, sessionStartTurnId),
        readingFlags: mirroredSteps.readingFlags(of),
      });
    const workedMsOf = (of: Taken): number => {
      const nowMs = Date.parse(options.now());
      const openWait = of.askingSince !== null ? Math.max(0, nowMs - of.askingSince) : 0;
      const elapsed = Math.max(0, nowMs - Date.parse(of.startedAt));
      return Math.max(0, elapsed - of.waitedMs - openWait);
    };
    const runRecordOf = (of: Taken): TurnRunRecord => {
      const { reading, readVersions } = safeFinalizeReading(of);
      return {
        steps: of.steps,
        workedMs: workedMsOf(of),
        reading,
        readVersions,
        compacted: of.compacted || (renewed && of.turnId === turnId),
      };
    };
    const coverageStatusOf = (of: Taken): { read: number; total: number } | null => {
      const { reading } = safeFinalizeReading(of, true);
      if (!reading || reading.kind === "open" || reading.total === null || reading.total <= 0) {
        return null;
      }
      return { read: reading.read, total: reading.total };
    };
    const passagesIn = (documentId: string) =>
      db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM passages p JOIN documents d ON d.id = p.document_id WHERE p.document_id = ? AND p.deleted_at IS NULL AND d.processing_version != 0",
        [documentId],
      )?.count ?? 0;
    const firstPassageOf = (documentId: string) =>
      db.get<{ id: string }>(
        "SELECT p.id FROM passages p JOIN documents d ON d.id = p.document_id WHERE p.document_id = ? AND p.deleted_at IS NULL AND d.processing_version != 0 ORDER BY p.position LIMIT 1",
        [documentId],
      )?.id;
    const previewOf = (of: Taken): { reply: string; citations: NoteCitation[] } => {
      const raw = of.written;
      if (raw === of.previewInput && !options.previewReplyCitations) return of.previewResult;
      const result = convFiles.previewTurnReply(
        options,
        raw,
        pairing.id,
        mindId,
        of.previewCache,
        tokensOfReply,
        conversation.id,
      );
      of.previewInput = raw;
      of.previewResult = result;
      return result;
    };
    const event = (
      of: Taken,
      rest: Partial<NoteTurnEvent> & Pick<NoteTurnEvent, "state">,
    ): NoteTurnEvent => {
      const live = rest.state === "working" ? previewOf(of) : null;
      return {
        conversationId: conversation.id,
        mindId,
        turnId: of.turnId,
        pairingId: pairing.id,
        doing: activeWholeCheck(of) ?? of.doing,
        problem: null,
        reply: live ? live.reply : of.written,
        citations: live ? live.citations : [],
        checkDoc: null,
        startedAt: of.startedAt,
        applied: of.applied,
        waiting: [...of.waiting.values()],
        made: of.made,
        noteChanges: noteChangesOf(of, mindId, (id, fallback) => options.titleOf(id) || fallback),
        fresh: false,
        // Said once, at the run's first request: the later ones continue the conversation it began.
        renewed: renewed && of.turnId === turnId,
        quiet,
        model: answeredOn,
        steps: of.steps.map((step) => ({ ...step })),
        documentsFound: of.found.size,
        questions: [...waitingOn.values()].map(questionOf),
        mode,
        modeNew,
        queued: sent.map((each) => each.turnId),
        held: heldIds(conversation.id),
        askedIn: askers.get(of.turnId) ?? null,
        ...rest,
      };
    };
    const tell = (each: NoteTurnEvent) => {
      if (
        each.state === "working" &&
        current &&
        each.turnId === current.turnId &&
        each.reply.trim() !== "" &&
        each.reply !== current.lastToldReply
      ) {
        current.lastToldReply = each.reply;
        current.lastReplyToldAt = performance.now();
      }
      try {
        options.turned(each);
      } catch (error) {
        options.log.warn("agents.ownAiConversation.eventFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    let pending: ReturnType<typeof setTimeout> | null = null;
    let pendingAt = Number.POSITIVE_INFINITY;
    // Once the run has ended, a call of it that finishes late, or a word, tells no window anything:
    // the turn's end is the last they hear of it.
    let over = false;
    const tellEveryMs = options.tellMs ?? TELL_EVERY_MS;
    const flushWorking = () => {
      if (pending !== null) {
        clearTimeout(pending);
        pending = null;
      }
      pendingAt = Number.POSITIVE_INFINITY;
      if (!signal.aborted && !over && current) {
        tell(event(current, { state: "working" }));
      }
    };
    const tellWorking = (delayMs?: number) => {
      if (signal.aborted || over) return;
      if (delayMs === 0) {
        flushWorking();
        return;
      }
      const delay = delayMs ?? tellEveryMs;
      const targetAt = performance.now() + delay;
      if (pending !== null && pendingAt <= targetAt) return;
      if (pending !== null) clearTimeout(pending);
      pendingAt = targetAt;
      pending = setTimeout(flushWorking, delay);
    };
    // A clock that stands still while the computer sleeps: a sleep isn't the AI gone quiet.
    let heardAt = performance.now();
    let calls = 0;
    let compacting = false;
    let quiet = false;
    const startLimit = createStartLimit(START_MS, signal, () => {
      lost ??= "no-answer";
      stop.abort();
    });
    const heard = () => {
      startLimit.alive();
      heardAt = performance.now();
      if (!quiet) return;
      quiet = false;
      tellWorking();
    };
    const quietMs = options.quietMs ?? QUIET_MS;
    const listen = () =>
      setInterval(
        () => {
          if (
            quiet ||
            over ||
            signal.aborted ||
            calls > 0 ||
            compacting ||
            waitingOn.size > 0 ||
            current?.doing?.kind === "background"
          )
            return;
          if (performance.now() - heardAt < quietMs) return;
          quiet = true;
          if (current) tell(event(current, { state: "working" }));
        },
        Math.min(1_000, quietMs / 4),
      );
    const uiLanguage = () =>
      options.language?.() === LANGUAGE_NAMES["zh-CN"] ? ("zh-CN" as const) : ("en" as const);
    /**
     * What a streamed Tool input names while the call is on its way to IncarnaMind's server:
     * read-only live preview only, never mutating `readDocIds` or `named` so a rejected call can
     * neither inflate counts nor shift later server calls (#3677, #4046).
     */
    const namedIn = (
      tool: AgentToolName,
      input: Record<string, unknown>,
    ): {
      summary: string;
      readBatch?: NoteReadBatch;
      documentIds?: readonly string[];
    } | null => {
      const one = (summary: string | null) => (summary !== null ? { summary } : null);
      if (tool === "search") return one(typeof input.query === "string" ? input.query : null);
      if (tool === "create_mind") return one(typeof input.title === "string" ? input.title : null);
      if (tool === "hand_over_file" && typeof input.path === "string") {
        return one(handedTitleOf(input.path) || null);
      }
      if (tool === "read_mind" || tool === "propose_changes") {
        return one(input.mindId === mindId ? options.titleOf(mindId) : null);
      }
      if (tool !== "read_passages" || !options.readNamed) return null;
      const passageId = [input.passageId, input.from].find((each) => typeof each === "string");
      let ref: AgentReadNamedRef | null = null;
      if (typeof passageId === "string") ref = { passageId };
      else if (typeof input.documentId === "string") ref = { documentId: input.documentId };
      else if (Array.isArray(input.documentIds)) {
        const documentIds = input.documentIds.filter(
          (id): id is string => typeof id === "string" && id !== "",
        );
        if (documentIds.length > 0) ref = { documentIds };
      } else if (typeof input.folderId === "string") {
        ref = { folderId: input.folderId };
      }
      if (!ref) return null;
      const found = options.readNamed(pairing.id, ref);
      if (!found) return null;
      const lang = uiLanguage();
      return summarizeNoteRead(found.items, found.folder, (key, params) =>
        translate(lang, key, params),
      );
    };
    const checkingDoing = (of: Taken): NoteDoing | null => {
      const p = of.turnChecks.current();
      return p ? { kind: "checking", ...p } : null;
    };
    const activeWholeCheck = (of: Taken): NoteDoing | null => {
      const p = of.wholeCheck?.pending ? of.wholeCheck.check.progress() : undefined;
      return p ? { kind: "checking", ...p } : null;
    };
    const checkThisNote = (of: Taken, start: (mindId: string) => OwnAiNoteCheck) => {
      if (of.wholeCheck) return of.wholeCheck.check;
      const check = of.checkAtSend ?? start(mindId);
      const watched = { check, pending: true };
      of.wholeCheck = watched;
      const unwatch = check.watch(() => {
        if (current === of && of.wholeCheck === watched) {
          heard();
          tellWorking();
        }
      });
      const onAbort = () => {
        unwatch();
        if (!check.userJoined || signal.reason === USER_STOP) check.stop();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void check.result.then((outcome) => {
        watched.pending = false;
        unwatch();
        signal.removeEventListener("abort", onAbort);
        if (current === of && of.wholeCheck === watched) {
          if (isNewerVersionCheckEnd(outcome)) of.newerVersion = true;
          if (outcome.kind === "complete" && outcome.end.outcome === "landed") {
            of.landedOnNote = "checked";
            if (of.activeCalls.length === 0) {
              of.doing = { kind: "landed", what: "checked" };
              tellWorking(0);
            } else {
              tellWorking();
            }
          } else {
            tellWorking();
          }
        }
      });
      return check;
    };
    const readDocCount = (of: Taken, previewDocIds?: readonly string[]): number => {
      let extra = 0;
      let seen: Set<string> | null = null;
      const addUnique = (ids: readonly string[] | undefined) => {
        if (!ids) return;
        for (const id of ids) {
          if (of.readDocIds.has(id) || seen?.has(id)) continue;
          if (!seen) seen = new Set();
          seen.add(id);
          extra += 1;
        }
      };
      for (const each of of.activeCalls) {
        if (each.tool === "read_passages") addUnique(each.documentIds);
      }
      addUnique(previewDocIds);
      return of.readDocIds.size + extra;
    };
    const keepsDoing = (of: Taken) =>
      of.doing?.kind === "background" ||
      of.doing?.kind === "compacting" ||
      (of.doing?.kind === "said" && !of.calledSince);
    const hasActiveOwn = (of: Taken) =>
      of.steps.some((each) => each.kind === "own" && each.going && each.action.kind !== "other");
    const doingCall = (
      of: Taken,
      tool: AgentToolName,
      summary: string,
      readBatch?: NoteReadBatch,
      documentIds?: readonly string[],
      preview = false,
    ) => {
      let count: number;
      if (tool === "read_passages") {
        count = readDocCount(of, preview ? documentIds : undefined);
      } else if (preview) {
        const seen = of.named.get(tool);
        count = (seen?.size ?? 0) + (summary !== "" && !seen?.has(summary) ? 1 : 0);
      } else {
        const seen = of.named.get(tool) ?? new Set<string>();
        if (summary !== "") seen.add(summary);
        of.named.set(tool, seen);
        count = seen.size;
      }
      of.calledSince = true;
      of.landedOnNote = null;
      of.doing = (CHECKING_TOOLS.has(tool) ? checkingDoing(of) : null) ?? {
        kind: "call",
        tool,
        summary,
        count,
        ...(documentIds && documentIds.length > 0 && { documentIds }),
        ...(readBatch && { readBatch }),
      };
    };
    const turnProblemOf = (failure: OwnAiFailure): NoteTurnProblem =>
      !signal.aborted && lostConnection(failure, options.runner)
        ? "offline"
        : failure === "lost-conversation"
          ? "failed"
          : PROBLEM_OF[failure];
    const outcomeOf = (
      of: Taken,
      end: OwnAiEnd,
    ): Pick<NoteTurnEvent, "state" | "problem" | "limit"> =>
      end.kind === "failed"
        ? {
            // What it made or changed stays: the request is told as landed, with why it stopped (#3955).
            state: landedIn(of) ? "landed" : "failed",
            problem: turnProblemOf(end.reason),
            ...(end.reason === "plan-limit" && end.limit && { limit: end.limit }),
          }
        : of.readOnly && of.applied.length === 0 && of.waiting.size === 0 && of.made.length === 0
          ? { state: "failed", problem: "read-only" }
          : of.keptYours && !landedIn(of)
            ? { state: "failed", problem: "kept-yours" }
            : of.newerVersion && !landedIn(of)
              ? { state: "failed", problem: "newer-version" }
              : of.checked === false && of.landedOnNote !== "checked"
                ? { state: "failed", problem: "no-marks" }
                : { state: "landed", problem: of.filesPrepareFailed ? "files-unavailable" : null };
    /**
     * How a request its AI answered itself ended: as `outcomeOf` has it, unless the AI wrote no
     * words and changed nothing, which the User is told rather than shown an empty reply (#3897).
     */
    const answeredOf = (
      of: Taken,
      end: OwnAiEnd,
    ): Pick<NoteTurnEvent, "state" | "problem" | "limit"> => {
      // Ended early after its words (#3955): what it changed lands with why, and with nothing
      // changed it failed, its words kept, so that sending it again never writes twice.
      if (end.kind === "finished" && end.endedBy !== undefined) {
        const problem = turnProblemOf(end.endedBy);
        const limit = end.endedBy === "plan-limit" ? end.endedLimit : undefined;
        return changedNothing(of) && end.endedAtAsk !== true
          ? { state: "failed", problem, ...(limit && { limit }) }
          : { state: "landed", problem, ...(limit && { limit }) };
      }
      const outcome = outcomeOf(of, end);
      if (outcome.state === "landed" && end.kind === "finished" && end.stoppedAnswering) {
        return end.reply.trim() === "" && changedNothing(of)
          ? { state: "failed", problem: "stalled" }
          : { state: "landed", problem: "stalled" };
      }
      if (outcome.state === "landed" && end.kind === "finished" && end.backgroundStopped) {
        return changedNothing(of) && end.endedAtAsk !== true
          ? { state: "failed", problem: "background-stopped" }
          : { state: "landed", problem: "background-stopped" };
      }
      if (
        outcome.state === "landed" &&
        end.kind === "finished" &&
        end.reply.trim() === "" &&
        end.endedAtAsk !== true &&
        changedNothing(of) &&
        end.backgroundNoReply === true
      )
        return { state: "failed", problem: "background-stopped" };
      return outcome.state === "landed" &&
        end.kind === "finished" &&
        end.reply.trim() === "" &&
        end.endedAtAsk !== true &&
        changedNothing(of)
        ? { state: "failed", problem: "no-reply" }
        : outcome;
    };
    /** Ends a request of the run: its record, and every window told. */
    const close = (
      of: Taken,
      outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">,
      reply: string,
      endedAtAsk = false,
      newest?: string,
    ) => {
      trace?.finish(of.turnId, outcome.state, { ...outcome, reply });
      const checkEnds = of.turnChecks.finish(!signal.aborted && !lost, checkRunPrefix);
      if (current === of) current = null;
      if (options.lifetime.aborted) {
        of.checks.clear();
        options.log.info("agents.ownAiConversation.endedAfterClose", {
          conversationId: conversation.id,
          turnId: of.turnId,
        });
        return;
      }
      if (outcome.state === "failed" || outcome.problem !== null) {
        options.log.warn("agents.ownAiConversation.ended", {
          problem: outcome.problem ?? "failed",
        });
      }
      const liveTitle = (id: string, fallback: string) => options.titleOf(id) || fallback;
      for (const item of of.made) item.title = liveTitle(item.mindId, item.title);
      for (const [id, item] of of.waiting) {
        of.waiting.set(id, { ...item, title: liveTitle(id, item.title) });
      }
      runSteps.settle(of.steps, outcome.state === "failed" ? "failed" : "stopped");
      const runRecord = runRecordOf(of);
      const told = event(of, {
        ...outcome,
        reply,
        doing: null,
        fresh: fresh && of.turnId === turnId,
        quiet: false,
        questions: [],
        workedMs: Math.max(0, Math.round(runRecord.workedMs)),
        reading: runRecord.reading,
        ...(endedAtAsk && outcome.state === "landed" && { endedAtAsk: true }),
        ...(newest !== undefined && reply !== "" && { newest: newest.trim() }),
      });
      const sendUsage = of.usageTracked && (options.usageEnabled?.() ?? true);
      const ended = endTurn(
        { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId: of.turnId },
        outcome,
        told,
        sendUsage
          ? {
              program: aiProgramOf(pairing.client),
              startedAt: of.startedAt,
              wroteNote: of.wroteNote || of.applied.length > 0 || of.waiting.size > 0,
              madeNote: of.made.length > 0,
              carriedCitations: of.wroteCitations,
            }
          : undefined,
        runRecord,
        of.waitingRequests,
        true,
        of.meetingWrite,
        of.landedOnNote === "checked",
        of.documentsReadable === true,
      );
      if (of.checks.size > 0 && sendUsage && !options.lifetime.aborted) {
        const endedAt = Date.parse(options.now());
        for (const [checkedId, entry] of of.checks) {
          const settled = checkEnds.get(checkedId);
          if (settled && settled.unkept > 0) entry.verdicts.addUnkept(settled.unkept);
          options.onCheckRun?.(
            checkRunFields({
              startedBy: "conversation",
              program: aiProgramOf(pairing.client),
              outcome:
                outcome.state === "stopped"
                  ? "stopped"
                  : entry.hadReport && outcome.state === "landed"
                    ? settled?.hasRemaining
                      ? "stopped"
                      : "done"
                    : "failed",
              durationMs: endedAt - entry.startedAt,
              verdicts: entry.verdicts.summary(),
            }),
          );
        }
      }
      of.checks.clear();
      lastEnd = ended ?? told;
    };
    // Requests whose AI took a later one while a call of theirs still ran, and their ends.
    const closingLater = new Set<Taken>();
    const pendingTurnEnds = new Set<PendingTurnEnd>();
    const closeLater = (of: Taken) => {
      const end = of.closing;
      of.closing = null;
      closingLater.delete(of);
      end?.();
    };
    /**
     * Its AI took a request sent meanwhile (#3765): the one before ends with no reply of its own,
     * the reply that comes next being the later one's, and what the run does is for this one now.
     */
    const take = (id: string) => {
      const at = sent.findIndex((each) => each.turnId === id);
      if (at === -1) return;
      const before = current;
      if (before) {
        const finishingBefore = replyWriting.hasActiveOrPending(before)
          ? replyWriting.finishOnTurnEnd(
              before,
              { kind: "finished", reply: "" },
              signal.aborted || Boolean(lost),
            )
          : null;
        const end = () => {
          const syntheticEnd: OwnAiEnd = { kind: "finished", reply: "" };
          const { outcome, reply } = replyWriting.finalizeTurn(
            before,
            syntheticEnd,
            (effective, used, cleanlyLanded) =>
              used || signal.aborted
                ? endedTurnOutcome(
                    lost,
                    signal.aborted,
                    syntheticEnd,
                    () => answeredOf(before, effective),
                    cleanlyLanded,
                  )
                : outcomeOf(before, effective),
            // Taken while a Stop lets the turn end: what it wrote stays, as at any Stop (#4144).
            () => (signal.aborted ? before.written.trim() : ""),
          );
          close(before, outcome, reply);
        };
        if (finishingBefore) {
          trackPendingTurnEnd(
            pendingTurnEnds,
            finishingBefore,
            () => {
              if (before.calls > 0) {
                before.closing = end;
                closingLater.add(before);
              } else end();
            },
            end,
          );
        } else if (before.calls > 0) {
          before.closing = end;
          closingLater.add(before);
        } else end();
      }
      const [taken] = sent.splice(at, 1);
      trace?.take(id);
      if (taken) {
        front.selection = null;
        front.words = taken.words;
        if (taken.fixAsk) front.fixAsk = true;
        else delete front.fixAsk;
        if (taken.purpose) front.purpose = taken.purpose;
        else delete front.purpose;
        if (noteAskPurpose.isMeetingNotesPurpose(taken.purpose)) front.meetingNotes = true;
        else delete front.meetingNotes;
        const liveTakenRevise = resolveLiveRevise(taken.mindId ?? mindId, taken.reviseProposal);
        if (liveTakenRevise) front.reviseProposal = liveTakenRevise;
        else delete front.reviseProposal;
      }
      latest = taking(
        id,
        options.now(),
        options.usageEnabled?.() ?? true,
        newTurnChecks(),
        taken?.scope,
      );
      latest.checkAtSend = taken?.checkAtSend;
      if (taken?.purpose?.kind === "check") latest.checked = false;
      convFiles.applySentFiles(latest, taken);
      current = latest;
      try {
        db.run(
          "UPDATE own_ai_turns SET outcome = 'working', started_at = ?1, updated_at = ?1 WHERE id = ?2 AND outcome = 'waiting'",
          [latest.startedAt, id],
        );
      } catch (error) {
        options.log.warn("agents.ownAiConversation.takenNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      if (!signal.aborted) tell(event(current, { state: "working" }));
    };
    /** What was sent meanwhile and never taken: the run is over, so it didn't reach its AI. */
    const unsent = (): boolean => {
      const ids = sent.splice(0).map((each) => each.turnId);
      if (ids.length === 0 || options.lifetime.aborted) return ids.length > 0;
      try {
        db.run(
          `UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ?
           WHERE outcome = 'waiting' AND id IN (${ids.map(() => "?").join(", ")})`,
          [options.now(), ...ids],
        );
      } catch (error) {
        options.log.warn("agents.ownAiConversation.unsentNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      options.changed?.(conversation.id);
      return true;
    };
    /**
     * Once the run is over (#3765), what it hands on when `goesOn` and the AI can still be reached:
     * each message sent into it that its AI never took. Otherwise none: those, and every message
     * held for the Note, can't be sent now.
     */
    let heldCleared = false;
    const carried = (goesOn: boolean) => {
      if (isDeleting(conversation.id)) return [];
      const can = goesOn && !options.lifetime.aborted && options.heldBack(pairing, mindId) === null;
      if (!can) heldCleared = heldUnsent(conversation.id);
      // One sent from a Note the program can no longer run in stays, to be kept as never sent (#4343).
      const goes = sent.filter((each) => can && options.heldBack(pairing, each.mindId) === null);
      for (const each of goes) sent.splice(sent.indexOf(each), 1);
      return goes;
    };
    /** Sends on what the run handed on, in a run begun with the first; with none, the oldest held. */
    const handOn = (next: typeof sent) => {
      if (options.lifetime.aborted || isDeleting(conversation.id)) return;
      const [first, ...rest] = next;
      if (!first) {
        nextHeld(conversation.id);
        return;
      }
      const going = running.get(conversation.id);
      let carrying = going;
      if (!carrying) {
        let firstWords: string;
        try {
          const prepared = prepareQueuedTurn(conversation.id, first, pairing, false);
          if (!prepared.ok) {
            handOn(rest);
            return;
          }
          firstWords = prepared.words;
        } catch (error) {
          options.log.warn("agents.ownAiConversation.carriedFormatFailed", {
            turnId: first.turnId,
            error: error instanceof Error ? error.name : "unknown",
          });
          sent.unshift(...next);
          unsent();
          nextHeld(conversation.id);
          return;
        }
        db.run(
          "UPDATE own_ai_turns SET request = ?1, outcome = 'working', started_at = ?2, updated_at = ?2 WHERE id = ?3 AND outcome = 'waiting'",
          [firstWords, options.now(), first.turnId],
        );
        const liveFirstRevise = resolveLiveRevise(first.mindId, first.reviseProposal);
        carrying = begin({
          mindId: first.mindId,
          pairing,
          turnId: first.turnId,
          conversation: conversationById(conversation.id) ?? conversation,
          request: firstWords,
          quote: "",
          caret: "",
          selection: null,
          model: turn.model,
          ...(first.scope && { scope: first.scope }),
          ...(first.fixAsk && { fixAsk: true as const }),
          ...(first.fix !== undefined && { fix: first.fix }),
          ...(first.composed !== undefined && { composed: first.composed }),
          ...(first.quoteCheck && { quoteCheck: first.quoteCheck }),
          ...(liveFirstRevise && { reviseProposal: liveFirstRevise }),
          ...(first.purpose && { purpose: first.purpose }),
          ...(first.checkAtSend && { checkAtSend: first.checkAtSend }),
        });
      }
      for (const each of going ? next : rest) carrying.live.send(each.turnId, each.words, each);
    };
    const mirroredSteps = convFiles.createMirroredStepTracker<Taken>({
      files: options.conversationFiles,
      client,
      conversationId: conversation.id,
      pairingId: pairing.id,
      ownSteps,
      noteRead: (ids) => sessions.noteRead(conversation.id, ids),
      doingCall: (of, tool, summary, documentIds) =>
        doingCall(of, tool, summary, undefined, documentIds),
      keepsDoing,
      remainingDoing: (of) => remainingDoing(of),
    });
    let activeGrant: ConversationTurnGrant | null = null;
    const replyWriting = createReplyWritingController<Taken>({
      enabled: options.conversationFiles !== undefined,
      conversationId: conversation.id,
      mindId: front.mindId,
      newCallId: () => `reply-write-${options.newId()}`,
      drafts,
      resolveTarget: (m, v, vi) => options.draftTarget?.(pairing.id, m, front, v, vi) ?? null,
      land: (m, p, t, id, c) =>
        activeGrant?.landReplyWriting?.(m, p, t, id, c) ?? Promise.resolve(null),
      cleanText: convFiles.cleanConversationText(options.conversationFiles, conversation.id),
      isStopped: () => signal.aborted || over || lost !== null,
      unshared: () => lost === "access",
      isLost: () => lost !== null,
      signal,
      hasLanded: landedIn,
      keepsDoing,
      hasActiveOwn,
      tellWorking,
      t: (key, params) => translate(uiLanguage(), key, params),
      onLandError: (error) => {
        options.log.warn("agents.ownAiConversation.replyWriteFailed", {
          conversationId: conversation.id,
          error: error instanceof Error ? error.name : "unknown",
        });
      },
      onDrainTimeout: () => callStop.abort(),
    });
    let staleModelDetected = false;
    let staleModelController: AbortController | null = null;
    let modelWasUnverified = turn.model !== undefined && !listed.has(client);
    const progress = (step: OwnAiProgress) => {
      if (staleModelDetected) return;
      if (step.kind === "said" && trace && hasNonWhitespace(step.delta ?? step.text))
        trace.current()?.firstText();
      if (step.kind === "tool" && !step.done) trace?.current()?.firstTool();
      if (step.kind === "mode") trace?.mode(step.mode);
      if (
        step.kind === "own" &&
        swallowOwnToolDescriptionRead(step, ownSteps, (of) => {
          if (of === current && !keepsDoing(of)) of.doing = remainingDoing(of);
          tellWorking();
        })
      )
        return;
      // A title in the stream is a preview. Only the program's classified event can change read scope.
      if (step.kind === "own" && step.preview) {
        if (!current || signal.aborted || over) return;
        replyWriting.onOwnProgress(current, step);
        if (mirroredSteps.handleOwn(current, step)) {
          tellWorking();
          return;
        }
        if (step.state === "dropped") {
          const entry = ownSteps.get(step.id);
          if (entry && runSteps.dropTitled(entry.of.steps, entry.step)) {
            ownSteps.delete(step.id);
            tellWorking();
          }
          return;
        }
        runSteps.titled(ownStep(current, step.id, mirroredSteps.actionFor(step.action)).step, step);
        tellWorking();
        return;
      }
      if (!isAllowedProgressStep(step) && !mirroredSteps.isMirroredRead(step)) {
        sessions.markUnknown(conversation.id);
      }
      if (!over && BEGUN[step.kind]) begun();
      // One its program took while a Stop let its turn end was sent, so it isn't handed on (#4144).
      const takenInStop = step.kind === "taken" && !options.lifetime.aborted;
      if (over || (signal.aborted && !takenInStop)) return;
      heard();
      if (step.kind === "heard" || step.kind === "outside") return;
      if (step.kind === "taken") {
        take(step.id);
        return;
      }
      if (step.kind === "answered") {
        const answered =
          step.end.kind === "finished" && grant.discoverOnlyUnlisted?.() === true
            ? ({ kind: "failed", reason: "tools-unavailable" } as const)
            : step.end;
        if (shouldRecheckOwnAiPreflight(answered)) invalidatePreflight(client);
        const closing = current;
        if (closing) {
          const finish = () => {
            const { outcome, reply } = replyWriting.finalizeTurn(
              closing,
              answered,
              (e, _used, cleanlyLanded) =>
                endedTurnOutcome(
                  lost,
                  signal.aborted,
                  answered,
                  () => answeredOf(closing, e),
                  cleanlyLanded,
                ),
              () => (answered.kind === "finished" ? answered.reply.trim() : ""),
            );
            close(
              closing,
              outcome,
              reply,
              answered.kind === "finished" && answered.endedAtAsk === true,
              answered.kind === "finished" ? answered.newest : undefined,
            );
          };
          if (
            replyWriting.hasActiveOrPending(closing) ||
            replyWriting.needsFinishOnReply(closing, answered, signal.aborted || Boolean(lost))
          ) {
            current = null;
            trackPendingTurnEnd(
              pendingTurnEnds,
              replyWriting.finishOnTurnEnd(closing, answered, signal.aborted || Boolean(lost)),
              finish,
              finish,
            );
          } else {
            finish();
          }
        }
        return;
      }
      if (step.kind === "compacting" || step.kind === "compacted") {
        compacting = step.kind === "compacting";
        if (current) {
          if (step.kind === "compacted") {
            current.compacted = true;
            current.tracker.resetOnCompaction();
          }
          current.doing = compacting ? { kind: "compacting" } : remainingDoing(current);
        }
        tellWorking();
        return;
      }
      if (step.kind === "models") {
        modelsChecked.add(client);
        invalidatedClients.delete(client);
        const offered = step.models.filter((each) => !CONTROL.test(each.value));
        if (offered.length > 0) {
          const prevListed = listed.get(client);
          listed.set(client, offered);
          let seen = previouslyOffered.get(client);
          if (!seen) {
            seen = new Set<string>();
            previouslyOffered.set(client, seen);
          }
          for (const each of offered) seen.add(each.value);
          const offeredValues = new Set(offered.map((each) => each.value));
          const listChanged = noteChoices.modelsListChanged(prevListed, offered);
          const droppedSaved = notePairingModels.saveModels(
            db,
            options.newId,
            options.now(),
            pairing.id,
            offered,
          );
          const droppedMem = dropStoredModelsForClient(client, offeredValues);
          if ((droppedSaved || listChanged) && !droppedMem) options.modeled?.(null, null);
          if (turn.model !== undefined && !offeredValues.has(turn.model)) {
            staleModelDetected = true;
            staleModelController?.abort();
          } else {
            modelWasUnverified = false;
          }
        }
        return;
      }
      if (step.kind === "modeRefused") {
        // The choice before it holds again, the one the run is still in, and the menu says why.
        if (
          (chosenModes.get(conversation.id) ??
            choiceHelpers.knownOwnMode(conversation.id, pairing.id)) === step.mode
        ) {
          const before = modeBefore.get(conversation.id);
          if (before === undefined) chosenModes.delete(conversation.id);
          else chosenModes.set(conversation.id, before);
          saveConversationMode(conversation.id, before ?? null);
        }
        refusedModes.set(conversation.id, step.reason);
        modeAnswers.get(conversation.id)?.();
        options.moded(conversation.id, mindId);
        tellWorking();
        return;
      }
      if (step.kind === "mode") {
        const recordOwnMode = (next: string) => {
          if (choiceHelpers.recordOwnMode(conversation.id, pairing.id, next)) {
            options.moded(null, "");
          }
        };
        if (firstMode) {
          firstMode = false;
          if (startedIn === undefined) {
            recordOwnMode(step.mode);
          } else if (step.mode !== startedIn && chosenModes.get(conversation.id) === startedIn) {
            // Started in another mode than the one asked, the choice didn't hold.
            chosenModes.delete(conversation.id);
            saveConversationMode(conversation.id, null);
            if (step.mode === "never") {
              recordOwnMode(step.mode);
            } else {
              refusedModes.set(conversation.id, "other");
            }
          }
        } else if (step.mode === "never" && chosenModes.get(conversation.id) === "default") {
          chosenModes.delete(conversation.id);
          saveConversationMode(conversation.id, null);
          recordOwnMode(step.mode);
        }
        modeAnswers.get(conversation.id)?.();
        if (mode !== step.mode) {
          mode = step.mode;
          modeNew =
            mode === "asks-next-request" ||
            db.get<{ found: number }>(
              `SELECT 1 AS found FROM own_ai_turns
               WHERE conversation_id = ? AND id != ? AND mode = ? AND deleted_at IS NULL LIMIT 1`,
              [conversation.id, turnId, mode],
            ) === undefined;
          options.moded(conversation.id, mindId);
          tellWorking();
        }
        return;
      }
      if (step.kind === "model") {
        answeredOn = step.model;
        if (
          choiceHelpers.recordRanModel(
            conversation.id,
            pairing.id,
            step.model,
            turn.model === undefined,
          )
        ) {
          options.modeled?.(null, null);
        }
        recordTurnModel(db, current?.turnId ?? turn.turnId, step.model);
        activeGrant?.setModel?.(step.model);
        tellWorking();
        return;
      }
      const now = current;
      if (!now) return;
      if (step.kind === "background") {
        now.written = step.reply;
        now.doing = {
          kind: "background",
          reply: step.reply,
          command: now.steps.some(
            (each) =>
              each.kind === "own" && each.action.kind === "command" && each.action.background,
          ),
        };
        tellWorking();
        return;
      }
      if (step.kind === "own") {
        replyWriting.onOwnProgress(now, step);
        if (mirroredSteps.handleOwn(now, step)) {
          tellWorking();
          return;
        }
        if (step.state === "dropped") return;
        const action = mirroredSteps.actionFor(step.action);
        const entry = ownStep(now, step.id, action);
        const taken = entry.step;
        runSteps.classified(taken);
        if (taken.action.kind === "other" || action.kind !== "other") {
          taken.action = action;
        }
        if (step.output !== undefined) taken.output = step.output;
        if (step.state === "refused") {
          taken.by = "refused";
          delete taken.going;
          if (entry.of === now && !keepsDoing(now)) now.doing = remainingDoing(now);
        } else if (step.state === "done" || step.state === "failed") {
          runSteps.finishOwn(taken, step.state === "failed");
          if (entry.of === now && !keepsDoing(now)) now.doing = remainingDoing(now);
        } else if (entry.of === now && step.state === "going") {
          now.calledSince = true;
          // A tool it names by its own name only ("ToolSearch") says nothing to the User: keep any
          // other running work on the line, else say it works.
          now.doing = action.kind === "other" ? remainingDoing(now) : { kind: "own", action };
        }
        tellWorking();
        return;
      }
      if (step.kind === "said") {
        const routed = replyWriting.onSaid(now, step.text, step.delta, step.partId);
        if (routed.kind === "consumed") return;
        const visible = routed.kind === "prose" ? routed.text : step.text;
        if (!hasNonWhitespace(visible)) return;
        // The words of one line grow as they come; a line that doesn't start as the last did is new.
        const last = now.steps.at(-1);
        if (last?.kind === "said" && visible.startsWith(last.text)) last.text = visible;
        else now.steps.push({ kind: "said", text: visible });
        const wasSaid = now.doing?.kind === "said";
        now.written = visible;
        now.doing = { kind: "said", text: "" };
        now.calledSince = false;
        const firstVisible = now.lastToldReply === "" && previewOf(now).reply.trim() !== "";
        const wait =
          firstVisible || !wasSaid
            ? 0
            : Math.max(0, now.lastReplyToldAt + STREAM_TELL_EVERY_MS - performance.now());
        tellWorking(wait);
        return;
      } else if (step.kind === "tool") {
        // Stream tool starts and inputs preview the call before IncarnaMind's server runs it
        // (without mutating `readDocIds`, `named` or `activeCalls`); once a server call is active,
        // `calling()` / `ended()` own the line, and `done` clears any stream-only preview (#4046).
        replyWriting.onToolProgress(now, step);
        if (!isAgentTool(step.name)) return;
        if (step.done) {
          const completed = step.id
            ? runSteps.finishCall(step.id, step.failed === true)
            : undefined;
          if (
            (completed === undefined ? !step.id : now.steps === completed) &&
            !keepsDoing(now) &&
            ((now.doing?.kind === "call" && now.doing.tool === step.name) ||
              (now.doing?.kind === "writing" && now.doing.tool === step.name))
          ) {
            now.doing = remainingDoing(now);
          }
          tellWorking();
          return;
        }
        const named =
          step.input && now.activeCalls.length === 0 ? namedIn(step.name, step.input) : null;
        if (step.id) {
          const call = runSteps.streamedCall(now.steps, step.id, step.name);
          if (call.going && named) Object.assign(call, named);
          tellWorking();
        }
        if (now.activeCalls.length > 0) {
          return;
        } else if (
          step.name === "propose_changes" &&
          (hasActiveOwn(now) ||
            (now.doing?.kind === "call" && now.doing.tool !== "propose_changes"))
        ) {
          return;
        } else if (!step.input) {
          doingCall(now, step.name, "", undefined, undefined, true);
        } else {
          // While the front Note already draws a live streamed draft for this call, keep the live
          // line on "Writing the change" rather than switching mid-stream (#4046).
          if (
            step.name === "propose_changes" &&
            drafts.hasActiveFor(conversation.id, front.mindId) &&
            step.input.mindId === front.mindId
          ) {
            now.doing = { kind: "writing", tool: "propose_changes", text: "" };
          } else if (named !== null) {
            doingCall(now, step.name, named.summary, named.readBatch, named.documentIds, true);
          }
        }
      } else if (step.kind === "draft") {
        if (options.draftTarget && !signal.aborted && !over) {
          const shown = drafts.applyDelta({
            conversationId: conversation.id,
            callId: step.callId,
            mindId: step.mindId,
            ...(step.version !== undefined ? { version: step.version } : {}),
            changes: step.changes,
            resolveTarget: (targetMindId, version) =>
              options.draftTarget?.(pairing.id, targetMindId, front, version) ?? null,
          });
          if (
            shown &&
            step.mindId === front.mindId &&
            !keepsDoing(now) &&
            now.activeCalls.length === 0 &&
            !hasActiveOwn(now) &&
            !(now.doing?.kind === "call" && now.doing.tool !== "propose_changes") &&
            (now.doing?.kind !== "writing" || now.doing.tool !== "propose_changes")
          ) {
            now.doing = { kind: "writing", tool: "propose_changes", text: "" };
            tellWorking();
          }
        }
        return;
      } else if (step.kind === "draftEnd") {
        drafts.clearCall(conversation.id, step.callId);
        if (
          !keepsDoing(now) &&
          now.doing?.kind === "writing" &&
          now.doing.tool === "propose_changes" &&
          !drafts.hasActiveFor(conversation.id, front.mindId)
        ) {
          now.doing = remainingDoing(now);
          tellWorking();
        }
        return;
      } else if (step.kind === "writing") {
        if (!isAgentTool(step.tool)) return;
        if (now.activeCalls.length > 0 || hasActiveOwn(now)) return;
        if (now.doing?.kind === "call" && now.doing.tool !== step.tool) return;
        if (now.doing?.kind === "call" && now.doing.tool === step.tool && now.doing.summary !== "")
          return;
        now.doing = { kind: "writing", tool: step.tool, text: "" };
      } else if (step.kind === "quoting") {
        // Only a Document the connection reaches: the quote is its own, from what it was given.
        const document = options
          .readNamed?.(pairing.id, { passageId: step.passageId })
          ?.items[0]?.name.trim();
        if (!document) return;
        now.doing = { kind: "quoting", document };
      } else if (step.kind === "thinking") {
        runSteps.thought(now.steps, step);
        if (!keepsDoing(now)) now.doing = remainingDoing(now);
      }
      tellWorking();
    };
    const remainingDoing = (of: Taken): NoteDoing | null => {
      const runningCall = of.activeCalls.at(-1);
      if (runningCall) {
        const count =
          runningCall.tool === "read_passages"
            ? readDocCount(of)
            : (of.named.get(runningCall.tool)?.size ?? 0);
        return (
          (CHECKING_TOOLS.has(runningCall.tool) ? checkingDoing(of) : null) ??
          activeCallDoing(runningCall, count)
        );
      }
      let otherGoing = false;
      for (let index = of.steps.length - 1; index >= 0; index -= 1) {
        const step = of.steps[index];
        if (step?.kind === "libraryIndex" && step.going) return { kind: "libraryIndex" };
        if (step?.kind === "own" && step.going) {
          if (step.action.kind !== "other") return { kind: "own", action: step.action };
          otherGoing = true;
        }
      }
      if (drafts.hasActiveFor(conversation.id, front.mindId) || replyWriting.isDrawing(of)) {
        return { kind: "writing", tool: "propose_changes", text: "" };
      }
      return (
        checkingDoing(of) ??
        (of.landedOnNote
          ? { kind: "landed", what: of.landedOnNote }
          : otherGoing
            ? null
            : { kind: "thinking" })
      );
    };
    /** The step of the agent's own call `id`, begun now in `of` if it wasn't heard yet. */
    const ownStep = (of: Taken, id: string | null, action: NoteAction) => {
      const known = id === null ? undefined : ownSteps.get(id);
      if (known) return known;
      const step: Extract<NoteStep, { kind: "own" }> = { kind: "own", action, going: true };
      runSteps.beginTiming(step);
      const entry = { step, of };
      if (id !== null) ownSteps.set(id, entry);
      of.steps.push(step);
      return entry;
    };
    const settle = (questionId: string, answer: NoteAnswered) => {
      try {
        db.run("UPDATE own_ai_questions SET answer = ?, updated_at = ? WHERE id = ?", [
          answer,
          options.now(),
          questionId,
        ]);
      } catch (error) {
        options.log.warn("agents.ownAiConversation.questionNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    /** A question of the agent's, waiting on the User until they answer or it is taken back. */
    const ask = (asked: OwnAiAsk, withdrawn: AbortSignal) =>
      new Promise<NoteAnswer>((resolve, reject) => {
        sessions.markUnknown(conversation.id);
        if (over || signal.aborted || withdrawn.aborted) {
          reject(new Error("The run is over."));
          return;
        }
        const id = options.newId();
        const of = current ?? latest;
        const { step } = ownStep(of, asked.step, asked.action);
        try {
          const at = options.now();
          db.run(
            `INSERT INTO own_ai_questions (id, turn_id, kind, value, server, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              of.turnId,
              asked.action.kind,
              asked.action.value,
              asked.action.server ?? null,
              at,
              at,
            ],
          );
        } catch (error) {
          options.log.warn("agents.ownAiConversation.questionNotKept", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
        const gone = () => {
          if (!waitingOn.delete(id)) return;
          if (waitingOn.size === 0 && of.askingSince !== null) {
            of.waitedMs += Math.max(0, Date.parse(options.now()) - of.askingSince);
            of.askingSince = null;
          }
          // Closing IncarnaMind leaves it open, for its next start to say it didn't run; the run
          // that waits on it still ends.
          if (!options.lifetime.aborted) {
            step.by = "stopped";
            delete step.going;
            if (current === of && !keepsDoing(of)) of.doing = remainingDoing(of);
            settle(id, "stopped");
            tellWorking();
          }
          reject(new Error("The question was taken back."));
        };
        withdrawn.addEventListener("abort", gone, { once: true });
        if (of.askingSince === null) of.askingSince = Date.parse(options.now());
        waitingOn.set(id, {
          id,
          asked,
          step,
          give(answer) {
            withdrawn.removeEventListener("abort", gone);
            waitingOn.delete(id);
            if (waitingOn.size === 0 && of.askingSince !== null) {
              of.waitedMs += Math.max(0, Date.parse(options.now()) - of.askingSince);
              of.askingSince = null;
            }
            const recorded = recordedNoteAnswer(answer, asked.options);
            step.by = recorded;
            if (recorded === "deny") {
              delete step.going;
              if (current === of && !keepsDoing(of)) of.doing = remainingDoing(of);
            } else {
              runSteps.beginTiming(step, true);
            }
            settle(id, recorded);
            heard();
            tellWorking();
            resolve(answer);
          },
        });
        heard();
        // Every window hears it at once: the User may be looking at another Note.
        tell(event(of, { state: "working" }));
      });
    turn.live.turnId = () => current?.turnId ?? null;
    turn.live.questions = () => [...waitingOn.values()].map(questionOf);
    turn.live.now = () => (over ? null : current ? event(current, { state: "working" }) : lastEnd);
    turn.live.answer = (questionId, answer) => {
      const waiting = waitingOn.get(questionId);
      if (!waiting || over || signal.aborted || !questionOf(waiting).answers.includes(answer))
        return;
      waiting.give(answer);
    };
    turn.live.send = (id, sentWords, meta = {}) => {
      const entryMindId = meta.mindId ?? mindId;
      const checkAtSend = meta.checkAtSend ?? options.checkInProgress?.(entryMindId);
      const entry: (typeof sent)[number] = {
        turnId: id,
        words: sentWords,
        mindId: entryMindId,
        ...(meta.scope && { scope: meta.scope }),
        ...(meta.fixAsk && { fixAsk: true as const }),
        ...(meta.fix !== undefined && { fix: meta.fix }),
        ...(meta.composed !== undefined && { composed: meta.composed }),
        ...(meta.quoteCheck && { quoteCheck: meta.quoteCheck }),
        ...(meta.reviseProposal && { reviseProposal: meta.reviseProposal }),
        ...(meta.purpose && { purpose: meta.purpose }),
        ...(meta.meetingTemplate && { meetingTemplate: meta.meetingTemplate }),
        ...(checkAtSend && { checkAtSend }),
      };
      sent.push(entry);
      handing.flush();
      turn.live.told();
    };
    turn.live.takeBack = (id, write) => (over ? null : handing.takeBack(id, turn.live.told, write));
    // Every window hears at once of a message sent or held, while the request before still runs
    // or after it ended.
    turn.live.told = () => {
      if (over) return;
      if (current) tell(event(current, { state: "working" }));
      else if (lastEnd) {
        lastEnd = {
          ...lastEnd,
          queued: sent.map((each) => each.turnId),
          held: heldIds(conversation.id),
        };
        tell(lastEnd);
      }
    };
    turn.live.unsent = () => unsent();
    turn.live.checkDocSaved = (id, bytes) => {
      if (over || !lastEnd || lastEnd.turnId !== id) return;
      lastEnd = { ...lastEnd, checkDoc: new Uint8Array(bytes) };
    };
    turn.live.runRecord = () => {
      const of = current ?? latest;
      runSteps.settle(of.steps, "failed");
      return runRecordOf(of);
    };
    turn.live.landed = () =>
      landedSnapshotOf(
        current ?? latest,
        mindId,
        (id, fallback) => options.titleOf(id) || fallback,
      );
    turn.live.usage = () => {
      const of = current ?? latest;
      return {
        startedAt: of.startedAt,
        wroteNote: of.wroteNote || of.applied.length > 0 || of.waiting.size > 0,
        madeNote: of.made.length > 0,
        carriedCitations: of.wroteCitations,
        tracked: of.usageTracked,
      };
    };
    turn.live.clearUsage = () => {
      latest.usageTracked = false;
      latest.checks.clear();
      if (current) {
        current.usageTracked = false;
        current.checks.clear();
      }
      for (const of of closingLater) {
        of.usageTracked = false;
        of.checks.clear();
      }
    };
    // A file it hands over is taken only from the conversation's own folder (#3653).
    let folder: string | null = null;
    try {
      folder = (await options.runner?.folder?.(conversation.id)) ?? null;
    } catch (error) {
      options.log.warn("agents.ownAiConversation.folderUnknown", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    // Local mode, a Stop or access taken back can come while the folder is looked up: then no
    // grant is made and nothing starts. From the grant to the run nothing waits.
    if (!options.lifetime.aborted) lost ??= options.heldBack(pairing, mindId);
    if (lost || signal.aborted) {
      over = true;
      callStop.abort();
      if (running.get(conversation.id)?.live === turn.live) running.delete(conversation.id);
      const next = carried(lost === null);
      unsent();
      endTurn(
        { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId },
        lost ? { state: "failed", problem: lost } : { state: "stopped", problem: null },
        {},
        latest.usageTracked && (options.usageEnabled?.() ?? true)
          ? {
              program: aiProgramOf(pairing.client),
              startedAt: latest.startedAt,
              wroteNote: false,
              madeNote: false,
              carriedCitations: false,
            }
          : undefined,
      );
      trace?.close(signal.aborted ? "stopped" : "failed");
      handOn(next);
      return;
    }
    front.folder = folder;
    // What a call did goes to the request the run was on as the call started: the AI may take one
    // sent meanwhile before the call ends (#3765).
    const recordProposeCall = (of: Taken, call: RunCall) =>
      recordProposeChangesCall(of, call, mindId, (targetId, title) => {
        touchNote(conversation.id, targetId, title, options.now());
        options.changed?.(conversation.id);
      });
    const heardCall = (of: Taken, call: RunCall, started?: Extract<NoteStep, { kind: "call" }>) => {
      if (over) return;
      if (signal.aborted) {
        recordProposeCall(of, call);
        return;
      }
      if (
        call.tool === "check_this_note" &&
        (of.wholeCheck?.pending || runSteps.hasRecordedCall(of.steps, "check_this_note"))
      ) {
        if (started) runSteps.discardCall(of.steps, started);
        return;
      }
      if (of.checked === false && checkCameBack(call)) of.checked = true;
      if (call.outcome === "refused" && call.problem === "read-only") of.readOnly = true;
      if (call.outcome === "refused" && call.writeProblem === "keep-yours") of.keptYours = true;
      if (isNewerVersionWriteCall(call, mindId)) of.newerVersion = true;
      if (call.outcome === "done" && call.effects.some((each) => each.action === "write"))
        of.wrote = true;
      if (call.outcome === "done" && call.tool === "create_mind") {
        if ((call.documentIds?.length ?? 0) > 0) of.wroteCitations = true;
        const wrote = call.effects.find(
          (each) => each.action === "write" && each.scope.kind === "mind",
        );
        const createdId = wrote?.scope.kind === "mind" ? wrote.scope.mindId : "";
        if (createdId !== "") {
          of.made.push({ mindId: createdId, title: call.summary });
          recordNoteChange(of, { mindId: createdId, title: call.summary, created: true });
          touchNote(conversation.id, createdId, call.summary, options.now());
          options.changed?.(conversation.id);
        }
      }
      if (call.outcome === "done" && call.tool === "propose_changes") {
        of.wroteNote = true;
        if ((call.documentIds?.length ?? 0) > 0) of.wroteCitations = true;
      }
      if (
        call.outcome === "done" &&
        call.tool === "check_mind_yourself" &&
        ((call.count ?? 0) > 0 || (call.checkReport?.verdicts.length ?? 0) > 0) &&
        of.usageTracked &&
        (options.usageEnabled?.() ?? true)
      ) {
        const target = call.effects.find(({ scope }) => scope.kind === "mind")?.scope;
        const checkedId =
          call.checkReport?.mindId ??
          (target?.kind === "mind" && target.mindId !== "" ? target.mindId : null);
        if (checkedId !== null) {
          let entry = of.checks.get(checkedId);
          if (!entry) {
            entry = {
              startedAt: Date.parse(options.now()),
              verdicts: createCheckVerdictTracker(),
              hadReport: false,
            };
            of.checks.set(checkedId, entry);
          }
          if (call.checkReport) {
            entry.verdicts.record(call.checkReport.verdicts);
            if (call.checkReport.finished) {
              of.checks.delete(checkedId);
              if (!options.lifetime.aborted) {
                options.onCheckRun?.(
                  checkRunFields({
                    startedBy: "conversation",
                    program: aiProgramOf(pairing.client),
                    outcome: "done",
                    durationMs: Date.parse(options.now()) - entry.startedAt,
                    verdicts: entry.verdicts.summary(),
                  }),
                );
              }
            }
          }
        }
      }
      if (of.usageTracked && (options.usageEnabled?.() ?? true)) {
        recordConversationCheckReport(of.checks, call, Date.parse(of.startedAt), (settled) => {
          if (!options.lifetime.aborted) {
            options.onCheckRun?.(
              checkRunFields({
                startedBy: "conversation",
                program: aiProgramOf(pairing.client),
                outcome: settled.outcome,
                durationMs: Date.parse(options.now()) - settled.startedAt,
                verdicts: settled.verdicts,
              }),
            );
          }
        });
      }
      if (
        call.outcome === "done" &&
        (call.tool === "publish_canvas" || call.tool === "update_canvas") &&
        call.canvasId
      ) {
        options.outputs?.recordTargetOutput({
          kind: "canvas",
          targetId: call.canvasId,
          versionNumber: call.canvasVersion ?? null,
          title: call.summary,
          pairingId: pairing.id,
          agent: pairing.name,
          model: answeredOn ?? turn.model ?? null,
          conversationId: conversation.id,
          turnId: of.turnId,
        });
      }
      if (
        call.outcome === "done" &&
        (call.tool === "save_as_word" || call.tool === "hand_over_file") &&
        call.fileId
      ) {
        options.outputs?.recordTargetOutput({
          kind: call.tool === "save_as_word" ? "word" : "file",
          targetId: call.fileId,
          versionNumber: call.fileVersion ?? call.handed?.version ?? null,
          title: call.handed?.title ?? call.summary,
          pairingId: pairing.id,
          agent: pairing.name,
          model: answeredOn ?? turn.model ?? null,
          conversationId: conversation.id,
          turnId: of.turnId,
          savedPath: call.saved?.path ?? null,
        });
      }
      recordProposeCall(of, call);
      const ids = call.documentIds ?? [];
      const uniqueIds = [...new Set(ids)];
      if (call.tool === "read_passages") {
        if (call.outcome === "done") {
          for (const id of uniqueIds) of.readDocIds.add(id);
        }
      } else if (call.summary !== "") {
        const seen = of.named.get(call.tool) ?? new Set<string>();
        seen.add(call.summary);
        of.named.set(call.tool, seen);
      }
      of.calledSince = true;
      if (call.outcome === "done" && (call.tool === "search" || call.tool === "read_passages")) {
        for (const id of uniqueIds) of.found.add(id);
      }
      const read =
        call.tool === "read_passages" &&
        call.outcome === "done" &&
        !call.readBatch &&
        uniqueIds.length === 1
          ? uniqueIds[0]
          : undefined;
      const mind = call.effects.find(({ scope }) => scope.kind === "mind")?.scope;
      const other = mind?.kind === "mind" && mind.mindId !== mindId ? mind.mindId : undefined;
      if (call.outcome === "done") {
        if (call.reads && call.reads.length > 0) {
          for (const readItem of call.reads) of.tracker.recordRead(readItem);
        }
        if (call.declared) of.tracker.recordDeclared(call.declared);
        if (call.tool === "search") {
          of.tracker.recordSearchCall(uniqueIds);
        } else if (call.tool === "list_minds") {
          if (call.touchedDocuments) of.tracker.recordListedDocuments();
        } else if (
          call.tool === "read_passages" ||
          call.tool === "read_deck" ||
          call.tool === "cite" ||
          call.tool === "check_citations" ||
          call.tool === "show_citation" ||
          (call.tool === "run_analysis" && call.touchedDocuments)
        ) {
          of.tracker.recordDocumentTool();
        } else if (
          call.tool === "read_mind" ||
          call.tool === "propose_changes" ||
          call.tool === "create_mind" ||
          call.tool === "check_mind" ||
          call.tool === "check_mind_yourself" ||
          call.tool === "report_check" ||
          call.tool === "publish_canvas" ||
          call.tool === "update_canvas"
        ) {
          of.tracker.recordNoteTool(
            other !== undefined || call.tool === "publish_canvas" || call.tool === "update_canvas",
          );
        }
      }
      if (read) {
        const priorRead = of.readOf.get(read) ?? 0;
        const sofar = priorRead + (call.count ?? 0);
        of.readOf.set(read, sofar);
        const total = passagesIn(read);
        const part = total > 0 && sofar < total ? Math.round((sofar / total) * 100) : undefined;
        const step: Extract<NoteStep, { kind: "call" }> = {
          kind: "call",
          tool: call.tool,
          summary: call.summary,
          documentId: read,
          ...(typeof call.durationMs === "number" && { durationMs: call.durationMs }),
          ...(part !== undefined && { part }),
          ...(part !== undefined && call.readCursor?.next && { next: call.readCursor.next }),
        };
        const row = runSteps.recordedCall(of.steps, step, started);
        of.unconfirmedReads.push({
          step: row,
          documentId: read,
          priorRead,
          total,
          ...(call.readCursor?.restart !== undefined && {
            continuation: call.readCursor.restart,
          }),
          ...(call.readCursor?.replay && { replay: call.readCursor.replay }),
        });
      } else {
        const step: Extract<NoteStep, { kind: "call" }> = {
          kind: "call",
          tool: call.tool,
          summary: call.summary,
          done: call.outcome === "done",
          ...(typeof call.durationMs === "number" && { durationMs: call.durationMs }),
          ...(call.writeProblem && { writeProblem: call.writeProblem }),
          ...(call.tool === "read_passages" &&
            call.outcome === "done" && { documentIds: uniqueIds }),
          ...(call.readBatch && { readBatch: call.readBatch }),
          ...(other && call.outcome === "done" && { mindId: other }),
          ...(other && call.tool === "propose_changes" && call.count && { waiting: call.count }),
          ...(other &&
            call.tool === "propose_changes" &&
            call.changeRequest && { requests: [call.changeRequest] }),
          ...(other &&
            call.tool === "propose_changes" &&
            call.blockIds &&
            call.blockIds.length > 0 && { blockIds: call.blockIds }),
          ...(call.saved && call.outcome === "done" && { file: call.saved }),
          ...(call.handed && call.outcome === "done" && { handed: call.handed }),
          ...(call.canvasId && call.outcome === "done" && { canvasId: call.canvasId }),
          ...(call.canvasVersion &&
            call.outcome === "done" && { canvasVersion: call.canvasVersion }),
          ...(call.fileId && call.outcome === "done" && { fileId: call.fileId }),
          ...(call.fileVersion && call.outcome === "done" && { fileVersion: call.fileVersion }),
        };
        const row = runSteps.recordedCall(of.steps, step, started);
        if (call.tool === "read_passages" && call.outcome === "done") {
          of.unconfirmedReads.push({
            step: row,
            priorRead: 0,
            total: 0,
            ...(call.readCursor?.restart !== undefined && {
              continuation: call.readCursor.restart,
            }),
            ...(call.readCursor?.replay && { replay: call.readCursor.replay }),
          });
        }
      }
      const targetMindId = mind?.kind === "mind" ? mind.mindId : null;
      if (applyCallLandedUpdate(of, call, targetMindId, mindId) && current === of) {
        if (pending !== null) {
          clearTimeout(pending);
          pending = null;
        }
        tell(event(of, { state: "working" }));
      } else {
        tellWorking();
      }
    };
    let { session_id: sessionId } = conversation;
    const renewId = () => {
      sessionId = options.newId();
      db.run("UPDATE own_ai_conversations SET session_id = ?, updated_at = ? WHERE id = ?", [
        sessionId,
        options.now(),
        conversation.id,
      ]);
    };
    if (unbegun) renewId();
    const hadEarlier = hasEarlierTurns(conversation.id, turnId);
    const willResume = !unbegun && hadEarlier;
    sessions.begin(conversation.id, hadEarlier || renewed);
    // Only this run's own calls and changes: another run of the connection, or the User's own
    // session of it, tells nothing here.
    const hears: ConversationHears = {
      ...(trace && { requestTrace: trace.current }),
      checkRunPrefix,
      calling: (tool, starting) => {
        const taken =
          (tool === "propose_changes" ? replyWriting.activeLandingTurn() : null) ?? current;
        const of = taken ?? latest;
        const startCheck = options.checkThisNote;
        const active: ActiveCall = {
          tool,
          summary: starting?.summary ?? "",
          ...(starting?.readBatch && { readBatch: starting.readBatch }),
          ...(starting?.documentIds && { documentIds: starting.documentIds }),
        };
        const started = runSteps.startedCall(of.steps, tool);
        Object.assign(started, active);
        calls += 1;
        of.calls += 1;
        of.activeCalls.push(active);
        heard();
        doingCall(of, tool, active.summary, active.readBatch, active.documentIds);
        tellWorking();
        return {
          own: of.own,
          // Applied in the Note while a request works on it: never between one's end and the next.
          asked: (change) => {
            of.applied.push(change);
            recordNoteChange(of, {
              mindId: change.mindId,
              title: options.titleOf(change.mindId),
              request: change.request,
              counts: {
                changed: change.changed,
                added: change.added,
                removed: change.removed ?? 0,
                tables: change.tables,
                tablesRemoved: change.tablesRemoved ?? 0,
              },
              ...(change.filled && { filled: true as const }),
              ...(change.blockIds && { blockIds: change.blockIds }),
            });
          },
          stopped: () => signal.aborted || over,
          signal: callSignal,
          unshared: () => lost === "access",
          ...(taken && startCheck && { checkThisNote: () => checkThisNote(taken, startCheck) }),
          applies: () => !windowless.has(of.turnId),
          checkShare: (targetMindId, create) => of.turnChecks.share(targetMindId, create),
          peekShare: (targetMindId) => of.turnChecks.peekShare(targetMindId),
          checkNumbering: (targetMindId) => of.turnChecks.numbering(targetMindId),
          onShareTask: (targetMindId, task) => of.turnChecks.claim(targetMindId, task),
          onCheckRepeated: (targetMindId, detail) => of.turnChecks.repeated(targetMindId, detail),
          landingDraft: (targetMindId, requestId, callId) => {
            drafts.landing(conversation.id, targetMindId, requestId, callId);
          },
          clearDraft: (targetMindId, callId) => {
            drafts.clearForCall(conversation.id, targetMindId, callId);
          },
          meetingWrite: (info) =>
            noteAskPurpose.recordMeetingWrite(db, options.onMeetingNotesTurnEnd, turn, of, info),
          coverageStatus: () => coverageStatusOf(of),
          analysisPhase: analysisPhaseHandler(tool, active, started, () => {
            if (!signal.aborted && !over && current === of && !keepsDoing(of)) {
              of.doing = remainingDoing(of);
              tellWorking(0);
            }
          }),
          called: (call) => heardCall(of, call, started),
          ended: () => {
            if (!signal.aborted) delete started.going;
            calls -= 1;
            of.calls -= 1;
            const at = of.activeCalls.lastIndexOf(active);
            if (at >= 0) of.activeCalls.splice(at, 1);
            heard();
            if (of.calls === 0) closeLater(of);
            // Its result goes back to the AI, which works on its next step: the line never names
            // as going on a call that has ended, and restores any sibling call still running.
            if (current === of && !keepsDoing(of)) {
              of.doing = remainingDoing(of);
              tellWorking();
            }
          },
        };
      },
      called: (call) => heardCall(current ?? latest, call),
      noteDocumentsRead: (ids) => sessions.noteRead(conversation.id, ids),
      markReadsUnknown: () => sessions.markUnknown(conversation.id),
      givenHandles: () => sessions.givenHandles(conversation.id),
      sessionReads: () => sessions.reads(conversation.id),
      preloadChecks: () =>
        buildPreloadChecks(
          (current ?? latest).turnChecks,
          () => signal.aborted || over,
          callSignal,
          () => lost === "access",
        ),
      ...convFiles.filesTurnHears(filesHooks, conversation.id, () => ({
        pairingId: pairing.id,
        mindId: front.mindId,
        ...((current ?? latest).scope && { scope: (current ?? latest).scope }),
        allDocuments: convFiles.isAllDocumentsTurn(turn),
      })),
      ...replyWriting.hearsFor(() => current ?? latest),
      ...(turn.narrow && { narrow: turn.narrow }),
      ...(convFiles.isAllDocumentsTurn(turn) && { allDocuments: true }),
    };
    const sealedCheck = isSealedCheckClient(client);
    const { entry: warmEntry, retiring: retiringWarm } = acquireWarmLease(
      pairing.id,
      client,
      conversation.id,
      mindId,
    );
    const leaseKey = warmEntry?.lease.id;
    const grant = warmEntry
      ? {
          launch: warmEntry.lease.launch,
          ...warmEntry.lease.beginTurn(front, hears),
        }
      : options.conversationGrant(pairing.id, front, hears);
    activeGrant = grant;
    grant.setModel?.(answeredOn ?? null);
    // Unbind warm MCP authority the moment Stop fires, not only after the graceful stop window ends.
    const onStopUnbind = () => {
      void grant.end().catch(() => undefined);
    };
    if (warmEntry !== null) {
      if (signal.aborted) onStopUnbind();
      else signal.addEventListener("abort", onStopUnbind, { once: true });
    }
    // Every window hears it started: one that sends another meanwhile sends it into this run.
    if (current) tell(event(current, { state: "working" }));
    const offReach = options.onReachChange(() => {
      if (!options.lifetime.aborted) lost ??= options.heldBack(pairing, mindId);
      if (lost) {
        stop.abort();
        return;
      }
      if (current && current.written.trim() !== "") tellWorking(0);
    });
    // Each run is given what waits to be taken: a run begun anew after a lost conversation too.
    const meanwhile = handing.begin;
    // The mode a run starts in, the one the input shows, and how it hears one chosen as it runs.
    const modesFor = (start: string | undefined) => {
      startedIn = start;
      firstMode = true;
      return {
        ...(start !== undefined && { start }),
        hear(listener: (mode: string, restore?: boolean) => void) {
          modeHears.set(conversation.id, listener);
          // One chosen in its first moments, before it could hear it, is told now: the User's own
          // setting too, for a run started in a mode chosen before.
          const chosen = chosenModes.get(conversation.id);
          const restoring = chosen === undefined && start !== undefined;
          const wanted =
            chosen ??
            (restoring ? choiceHelpers.knownOwnMode(conversation.id, pairing.id) : undefined);
          if (
            (restoring && (wanted !== undefined || client !== "claude-code")) ||
            (wanted !== undefined && wanted !== (mode ?? start))
          ) {
            modeBefore.set(conversation.id, start);
            listener(wanted ?? "", restoring);
          }
          return () => {
            if (modeHears.get(conversation.id) === listener) {
              modeHears.delete(conversation.id);
              modeAnswers.get(conversation.id)?.();
            }
          };
        },
      };
    };
    const isMeetingNotes = noteAskPurpose.isMeetingNotesPurpose(turn.purpose);
    let preloadedCheckTask: string | undefined;
    let checkPreloadAttempted = false;
    let preloadedMeetingTranscript: string | undefined;
    let transcriptPreloadAttempted = false;
    let resolvedMeetingTemplate: OwnAiLiveMeeting["template"] | undefined;
    /** `only`: what goes in it, else what was prepared that the program takes whole. */
    const promptForTurn = (resume: boolean, recordDelivery = false, only?: RequestPreloads) => {
      const isCardFollowUp =
        turn.reviseProposal !== undefined || turn.composed?.kind === "card-followup";
      const promptQuote = isCardFollowUp ? "" : turn.quote;
      const wordsNow = syncSentRequest(
        {
          turnId,
          words: turn.request,
          fix: turn.fix,
          composed: turn.composed,
          quoteCheck: turn.quoteCheck,
          purpose: turn.purpose,
        },
        pairing,
        mindId,
        conversation.id,
        {
          isMeetingNotes,
          meetingTemplate: resolvedMeetingTemplate,
          conversationId: conversation.id,
        },
        promptQuote,
        turn.caret,
      );
      turn.request = wordsNow;
      const live = withMeetingTemplate(
        options.liveMeeting?.(mindId, isMeetingNotes) ?? null,
        resolvedMeetingTemplate,
      );
      const ok = !resume && !fallbackPartBound.has(conversation.id);
      const s = resolvePromptScope(options, pairing.id, mindId, grant, ok, !filesHooks);
      const requestWith = (preloads: RequestPreloads, record?: boolean) => {
        const meeting = attachDeliveredMeetingTranscript(
          live,
          preloads.transcript ? preloadedMeetingTranscript : undefined,
          grant.deliverPreloadedMeetingTranscript,
          record === true,
          current ?? latest,
        );
        const prompt = convFiles.conversationPrompt(
          options.conversationFiles,
          options.titleOf(mindId),
          mindId,
          wordsNow,
          promptQuote,
          turn.caret,
          meeting,
          options.language?.() ?? null,
          options.checksWritten?.() ?? false,
          s.folderParts,
          options.noteEmpty?.(mindId) ?? false,
          sealedCheck,
          preloads.offer
            ? checkTaskAtDelivery(preloadedCheckTask, grant.deliverPreloadedCheckTask, record)
            : undefined,
          s.searchScope,
          convFiles.withExamplesLine(turnFiles.opts(), options, pairing.id, mindId),
          turn.purpose?.kind === "check",
        );
        return { meeting, prompt };
      };
      const ready = { transcript: !!preloadedMeetingTranscript, offer: !!preloadedCheckTask };
      const sent = fittingRequest(
        client,
        turnFiles.instructions(),
        ready,
        requestWith,
        recordDelivery,
        only,
      );
      notePromptDisclosures(conversation.id, sent.meeting, s.disclosureParts);
      return sent.prompt;
    };
    const runOnce = async (resume: boolean, sid: string) => {
      if (signal.aborted) {
        return { kind: "failed" as const, reason: "other" as const };
      }
      if (resolvedMeetingTemplate === undefined && isMeetingNotes) {
        resolvedMeetingTemplate =
          (turn.purpose && (await options.meetingTemplate?.(mindId, turn.purpose))) ?? null;
        if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
      }
      if (!transcriptPreloadAttempted) {
        transcriptPreloadAttempted = true;
        preloadedMeetingTranscript = await prepareMeetingTranscriptForTurn(
          turn,
          isMeetingNotes,
          () => options.liveMeeting?.(mindId, true) ?? null,
          grant.prepareMeetingTranscript,
        );
        if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
      }
      await turnFiles.prepare(turn, latest);
      if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
      if (
        !checkPreloadAttempted &&
        !sealedCheck &&
        turn.quote === "" &&
        !turn.reviseProposal &&
        turn.composed?.kind !== "card-followup" &&
        !(options.noteEmpty?.(mindId) ?? false) &&
        (Boolean(turn.narrow) ||
          turn.purpose?.kind === "check" ||
          looksLikeWholeNoteCheck(turn.request))
      ) {
        checkPreloadAttempted = true;
        const prepared = await grant.prepareCheckTask?.(
          turn.purpose?.kind === "check" && turn.purpose.again === true,
        );
        if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
        if (prepared) preloadedCheckTask = prepared;
      }
      const wantModels = !modelsChecked.has(client);
      const toolsFailedController = new AbortController();
      let toolsFailedMidRun = false;
      const stopToolsWatch = grant.onToolsUnavailable?.(() => {
        toolsFailedMidRun = true;
        toolsFailedController.abort();
      });
      staleModelController = turn.model !== undefined && wantModels ? new AbortController() : null;
      const signals: AbortSignal[] = [signal];
      if (stopToolsWatch) signals.push(toolsFailedController.signal);
      if (staleModelController) signals.push(staleModelController.signal);
      const runSignal = signals.length === 1 ? signal : AbortSignal.any(signals);
      const refuseRunning = (problem: NoteTurnProblem) => {
        const refused = current;
        current = null;
        askers.delete(turnId);
        windowless.delete(turnId);
        options.changed?.(conversation.id);
        if (refused) tell(event(refused, { state: "failed", problem }));
      };
      const initialPrompt = options.runner
        ? noteAskRefusal.prepareOrRefuseQueuedTurn({
            db,
            log: options.log,
            now: options.now,
            agent: options.agentName(pairing.id),
            client: options.agentClient?.(pairing.id) ?? client,
            turnId,
            prepare: () => promptForTurn(resume, false),
            onRefused: refuseRunning,
          })
        : null;
      if (initialPrompt && !initialPrompt.ok) {
        stopToolsWatch?.();
        return {
          kind: "failed" as const,
          reason: "other" as const,
          ...(initialPrompt.kept && { handOnQueued: true as const }),
        };
      }
      turnFiles.markReadable(latest, Boolean(options.runner));
      startLimit.begin();
      return options.runner
        ? options.runner
            .run({
              client,
              server: grant.launch,
              ...(leaseKey !== undefined && { leaseKey }),
              ...(grant.waitForToolsListed && { waitForToolsListed: grant.waitForToolsListed }),
              ...(grant.toolsAlive && { toolsAlive: grant.toolsAlive }),
              tools: "all",
              ...(options.conversationFiles && { conversationFiles: true }),
              own: { ask: trace ? traceQuestion(trace, ask) : ask, meanwhile },
              ...(trace && { trace }),
              instructions: turnFiles.instructions(),
              prompt: initialPrompt?.words ?? promptForTurn(resume, false),
              buildPrompt: () => promptForTurn(resume, false),
              ...((turn.fix !== undefined ||
                turn.composed?.kind === "update-citation" ||
                turn.quoteCheck !== undefined ||
                preloadedCheckTask !== undefined ||
                preloadedMeetingTranscript !== undefined) && {
                deliverPrompt: deliveryOf((record, only) => promptForTurn(resume, record, only)),
              }),
              onProgramVersion: (reported) =>
                grant.setProgramVersion?.(fallbackPartBound.has(conversation.id) ? null : reported),
              onPartDelivery: (verified) =>
                grant.setPartDelivery?.(!fallbackPartBound.has(conversation.id) && verified),
              onDeliverySettled: () => {
                (current ?? latest)?.unconfirmedReads.splice(0);
              },
              onOutputTruncated: (keptFraction) => {
                fallbackPartBound.add(conversation.id);
                grant.setProgramVersion?.(null);
                grant.setPartDelivery?.(false);
                sessions.markUnknown(conversation.id);
                current?.tracker.markOutputTruncated();
                const of = current ?? latest;
                if (!of) return;
                const cut = of.unconfirmedReads.splice(0);
                const rewound = new Set<string>();
                for (const entry of cut) {
                  if (entry.documentId !== undefined && !rewound.has(entry.documentId)) {
                    rewound.add(entry.documentId);
                    if (entry.priorRead > 0) of.readOf.set(entry.documentId, entry.priorRead);
                    else of.readOf.delete(entry.documentId);
                  }
                  const keptPct =
                    keptFraction !== undefined && keptFraction > 0 && keptFraction < 1
                      ? Math.max(1, Math.min(99, Math.round(keptFraction * 100)))
                      : undefined;
                  const existing =
                    entry.step.part !== undefined && entry.step.part > 0 && entry.step.part < 100
                      ? entry.step.part
                      : undefined;
                  entry.step.part =
                    keptPct !== undefined
                      ? existing !== undefined
                        ? Math.min(existing, keptPct)
                        : keptPct
                      : existing !== undefined
                        ? existing
                        : entry.total > 1 && entry.priorRead > 0
                          ? Math.max(
                              1,
                              Math.min(99, Math.round((entry.priorRead / entry.total) * 100)),
                            )
                          : 1;
                  if (entry.replay) {
                    entry.step.replay = entry.replay;
                    delete entry.step.next;
                    continue;
                  }
                  const next =
                    entry.continuation ??
                    entry.step.next ??
                    (entry.documentId ? firstPassageOf(entry.documentId) : undefined);
                  if (next !== undefined) entry.step.next = next;
                }
                if (cut.length === 0) of.readOf.clear();
                if (current === of && !signal.aborted && !over) {
                  if (pending !== null) {
                    clearTimeout(pending);
                    pending = null;
                  }
                  tell(event(of, { state: "working" }));
                }
              },
              conversation: { key: conversation.id, sessionId: sid, resume },
              ...(turn.model !== undefined && { model: turn.model }),
              ...(options.runner?.choosesModes(client) && {
                modes: modesFor(chosenModes.get(conversation.id)),
              }),
              ...(wantModels && { listModels: true }),
              progress,
              signal: runSignal,
              stops: stop.stops,
            })
            .then((result) => {
              if (staleModelDetected) return { kind: "failed" as const, reason: "other" as const };
              if (
                !signal.aborted &&
                (toolsFailedMidRun ||
                  (result.kind === "finished" && grant.discoverOnlyUnlisted?.() === true))
              ) {
                return { kind: "failed" as const, reason: "tools-unavailable" as const };
              }
              if (result.kind === "finished" && wantModels) {
                modelsChecked.add(client);
              }
              if (!signal.aborted && shouldRecheckOwnAiPreflight(result)) {
                invalidatePreflight(client);
              }
              return result;
            })
            .catch((error: unknown) => {
              if (staleModelDetected) return { kind: "failed" as const, reason: "other" as const };
              if (!signal.aborted && toolsFailedMidRun) {
                return { kind: "failed" as const, reason: "tools-unavailable" as const };
              }
              const refusedProblem = noteAskRefusal.oversizedTurnProblem(error);
              if (
                refusedProblem !== null &&
                current?.turnId === turnId &&
                current.written === "" &&
                changedNothing(current) &&
                noteAskRefusal.markTurnOversized(db, options.log, {
                  turnId,
                  problem: refusedProblem,
                  agent: options.agentName(pairing.id),
                  client: options.agentClient?.(pairing.id) ?? client,
                  now: options.now(),
                })
              ) {
                refuseRunning(refusedProblem);
                return {
                  kind: "failed" as const,
                  reason: "other" as const,
                  handOnQueued: true as const,
                };
              }
              trace?.current()?.record("error", traceError(error));
              if (!signal.aborted) {
                invalidatePreflight(client);
                options.log.warn("agents.ownAiConversation.runFailed", {
                  error: error instanceof Error ? error.name : "unknown",
                });
              }
              return { kind: "failed" as const, reason: "other" as const };
            })
            .finally(() => {
              staleModelController = null;
              stopToolsWatch?.();
              turnFiles.end();
              handing.end();
            })
        : Promise.resolve({ kind: "failed" as const, reason: "other" as const });
    };

    let end: OwnAiEnd | undefined;
    let listening: ReturnType<typeof setInterval> | undefined;
    try {
      listening = listen();
      if (retiringWarm && !signal.aborted) await waitOrAbort(retiringWarm, signal);
      if (!signal.aborted) {
        end = await runOnce(willResume, sessionId);
        // Saved model from a previous start no longer offered: drop it and run the default (#4442).
        if (staleModelDetected && !signal.aborted) {
          staleModelDetected = false;
          modelWasUnverified = false;
          turn.model = undefined;
          end = await runOnce(willResume, sessionId);
        } else if (
          modelWasUnverified &&
          !modelsChecked.has(client) &&
          end.kind === "failed" &&
          !signal.aborted &&
          !lost &&
          (current?.written ?? "") === "" &&
          (!current || changedNothing(current)) &&
          end.reason === "other" &&
          !end.handOnQueued
        ) {
          modelWasUnverified = false;
          const prevModel = turn.model;
          turn.model = undefined;
          end = await runOnce(willResume, sessionId);
          if (end.kind === "finished") {
            chosenModels.delete(conversation.id);
            notePairingModels.saveChosenModel(db, options.newId, options.now(), pairing.id, null);
            options.modeled?.(conversation.id, mindId);
            options.modeled?.(null, null);
          } else if (prevModel !== undefined && !modelsChecked.has(client)) {
            turn.model = prevModel;
          }
        }
        if (end.kind === "finished" && !signal.aborted) begun();
        if (end.kind === "failed" && end.reason === "lost-conversation" && !signal.aborted) {
          // Claude Code's own sweep, or the User, removed it: a new one starts, under a new id.
          replyWriting.discardAll();
          drafts.clearConversation(conversation.id);
          fresh = true;
          sessionStartTurnId = turnId;
          if (current) {
            current.compacted = true;
            current.tracker.resetOnCompaction();
          }
          sessions.restart(conversation.id);
          renewId();
          end = await runOnce(false, sessionId);
        }
        if (current && end) {
          void replyWriting.finishOnTurnEnd(current, end, signal.aborted || Boolean(lost));
        }
      }
    } finally {
      if (!signal.aborted && !lost) {
        try {
          if (!(await replyWriting.drainPending(pendingTurnEnds, signal))) {
            options.log.warn("agents.ownAiConversation.replyDrainTimedOut", {
              conversationId: conversation.id,
            });
          }
        } catch (error) {
          options.log.warn("agents.ownAiConversation.replyDrainFailed", {
            conversationId: conversation.id,
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      } else {
        await replyWriting.cancelInFlight(pendingTurnEnds);
      }
      if (!signal.aborted && !lost && current && current.lastToldReply === "") {
        try {
          if (previewOf(current).reply.trim() !== "") flushWorking();
        } catch (error) {
          options.log.warn("agents.ownAiConversation.finalPreviewFailed", {
            conversationId: conversation.id,
            turnId: current.turnId,
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      over = true;
      startLimit.end();
      drafts.clearConversation(conversation.id);
      callStop.abort();
      signal.removeEventListener("abort", onStopUnbind);
      clearInterval(listening);
      offReach();
      if (pending !== null) clearTimeout(pending);
      pending = null;
      try {
        await grant.end();
      } catch (error) {
        options.log.warn("agents.ownAiConversation.grantEndFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      if (warmEntry !== null) {
        warmEntry.inUse = false;
        const runnerRetainedWarm =
          options.runner?.hasWarm?.(client, conversation.id, warmEntry.lease.id) === true;
        const keepWarm =
          !lost &&
          !options.lifetime.aborted &&
          options.heldBack(pairing, mindId) === null &&
          warmLeases.get(warmEntry.key) === warmEntry &&
          ((end !== undefined &&
            end.kind === "finished" &&
            !signal.aborted &&
            !end.backgroundStopped &&
            !end.endedAtAsk &&
            (options.runner?.hasWarm === undefined || runnerRetainedWarm)) ||
            (stop.signal.aborted && runnerRetainedWarm));
        if (keepWarm) {
          scheduleLeaseIdle(warmEntry);
        } else {
          await closeLeaseEntry(warmEntry);
          if (!(retiringWarm && end === undefined)) {
            await options.runner?.closeWarm?.(client, conversation.id)?.catch(() => undefined);
          }
        }
      }
      if (running.get(conversation.id)?.live === turn.live) running.delete(conversation.id);
      // A call that never ended keeps no request from its end.
      for (const of of closingLater) closeLater(of);
      current?.turnChecks.finish(!signal.aborted && !lost, checkRunPrefix);
    }
    const finalEnd = end ?? { kind: "failed" as const, reason: "other" as const };
    // A message sent into the run that its AI never took isn't refused once the reply ends or the
    // User stops it: the next run begins with it (#3765). Failed or held back, it stays never sent.
    const next = carried(
      !lost &&
        (finalEnd.kind === "finished" ||
          stop.signal.aborted ||
          (finalEnd.kind === "failed" && finalEnd.handOnQueued === true && !signal.aborted)),
    );
    // What its AI never took is kept as such before the last end is told: every window reads the
    // conversation again on that.
    const neverTaken = unsent();
    if (current) {
      const finishedTurn = current;
      const { outcome, reply } = replyWriting.finalizeTurn(
        finishedTurn,
        finalEnd,
        (e, _used, cleanlyLanded) =>
          endedTurnOutcome(
            lost,
            signal.aborted,
            finalEnd,
            () => answeredOf(finishedTurn, e),
            cleanlyLanded,
          ),
      );
      close(
        finishedTurn,
        outcome,
        reply,
        !lost && !signal.aborted && finalEnd.kind === "finished" && finalEnd.endedAtAsk === true,
        finalEnd.kind === "finished" ? finalEnd.newest : undefined,
      );
    } else if (
      (neverTaken || next.length > 0 || heldCleared) &&
      lastEnd &&
      !options.lifetime.aborted
    ) {
      tell({ ...lastEnd, queued: [], held: heldIds(conversation.id) });
    }
    trace?.close(signal.aborted ? "stopped" : finalEnd.kind, finalEnd);
    handOn(next);
  }

  const filesCleanup = convFiles.conversationFilesCleanup(db, options);
  const typing = convFiles.createConversationFilesTyping(db, options, {
    runsOn: async (mindId) => (await availableHostedCandidates(options.askable(mindId)))[0] ?? null,
    latestConversationId,
    busy: (id) => running.has(id) || preflighting.has(id) || held.has(id),
    check: (pairing, conversationId, mindId) =>
      checkTyped(pairing, conversationId, mindId).catch((error: unknown) => {
        options.log.warn("agents.ownAiConversation.typedCheckFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }),
  });
  const controls = createNoteControls({
    db,
    newId: options.newId,
    now: options.now,
    ...(options.runner && { runner: options.runner }),
    modeAnswerMs: MODE_ANSWER_MS,
    controlChars: CONTROL,
    words,
    askable: options.askable,
    heldBack: options.heldBack,
    canRun,
    clientOf,
    defaultPairing,
    conversationById,
    saveConversationMode,
    latestConversationId,
    runningPairingOf: (id) => running.get(id)?.pairing,
    runningModeOf: (id) => running.get(id)?.live.now()?.mode ?? undefined,
    preflightReady,
    invalidatedClients,
    listed,
    ranOn,
    lastOwnModel,
    chosenModels,
    pendingModels,
    chosenModes,
    ownModes,
    lastOwnMode,
    pendingModes,
    modeBefore,
    modeHears,
    refusedModes,
    modeAnswers,
    storedModelFor,
    offersFor: canChooseModelFor,
    dropClientState,
    ...(options.modeled && { modeled: options.modeled }),
    moded: options.moded,
  });
  return {
    ask,
    askNarrow: (input: NoteRequestInput, narrow: SingleSentenceCheckScope) =>
      askNow(input, input.mindId, () => null, narrow),
    modeFor,

    /**
     * The installed hosted Note candidates for `mindId` (or any Note when null), ordered
     * identically to `askInNote` so the Note composer and its controls match the core's selection.
     */
    hostedCandidates(mindId: string | null): Promise<AgentPairing[]> {
      return availableHostedCandidates(options.askable(mindId));
    },

    /**
     * The connection a request from this Note would run on in the background, as its input runs
     * one, starting nothing (#3762): set up for Claude Code or Codex, reading the Note, its
     * command on this computer. Null for none. The consent is asked, where it must be, by the
     * request itself.
     */
    async runsOn(mindId: string): Promise<AgentPairing | null> {
      return (await availableHostedCandidates(options.askable(mindId), true))[0] ?? null;
    },

    stop(conversationId: string): void {
      stop(conversationId, USER_STOP);
    },

    now,
    activeConversationIds,
    runningTurns,
    unseenTurns,
    markSeen,
    noteChanged,
    choiceWaits,
    noteDrafts,
    answer,
    discard,
    restoreDiscarded,
    sendNow,
    editHeld,
    windowGone,
    turns,
    turnsForMind,
    mindIdOfTurn,
    turnForCheck,
    saveCheckDoc,
    list,

    /** The newest live conversation that touched `mindId` (for `pairingId` when given), or null (#3731). */
    latestFor(mindId: string, pairingId?: string): string | null {
      return latestConversationId(mindId, pairingId);
    },

    activeByPairing: () => activeNoteConversation.read(db),

    selectActive: (pairingId: string, conversationId: string | null) =>
      activeNoteConversation.set(db, options.newId, options.now(), pairingId, conversationId),

    rename,
    remove,
    models: controls.models,
    chooseModel: controls.chooseModel,
    chooseMode: controls.chooseMode,
    dropPurged,
    stopPairing,
    resetPairingModes,
    forgetPairing,
    closeWarm,
    pairingsWithConversations: typing.pairingsWithConversations,
    typed: typing.typed,
    clearUsage,
    ...filesCleanup,
    invalidatePreflight,
  };
}

export type OwnAiConversations = ReturnType<typeof createOwnAiConversations>;
