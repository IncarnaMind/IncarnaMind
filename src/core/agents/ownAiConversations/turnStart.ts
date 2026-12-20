import { isLibraryDocumentId } from "../../../shared/libraryFacts";
import { type CheckNumbering, newCheckNumbering } from "../../answers/checks/judgedOutside";
import type {
  AgentPairing,
  NoteComposedRequest,
  NoteFixRequest,
  NoteQuoteCheck,
  NoteRequestInput,
  NoteRequestPurpose,
  NoteRequestStart,
  NoteReviseProposal,
  NoteTurnEvent,
  SearchScope,
} from "../../api";
import { InvalidInputError, isRecord } from "../../errors";
import { type AiProgram, aiProgramOf } from "../../usageEvents";
import type { AgentNoteFolderParts } from "../access";
import type { SelectedInBlock, SingleSentenceCheckScope } from "../askedChecks";
import type * as noteAskPurpose from "../noteAskPurpose";
import type { OwnAiLiveMeeting } from "../noteRequestPrompt";
import type { OwnAiNoteCheck } from "../ownRun";
import {
  createRequestTraceChannel,
  selectConversationTraceStore,
  traceError,
} from "../requestTrace";
import { liveReviseProposal } from "../reviseProposal";
import { RunStop } from "../runStop";
import type { createConversationSessions } from "../sessionState";
import { clientOf, words } from "./constants";
import type { ConverseTurn, Held, Live, Running, TurnRunRecord } from "./runtimeTypes";
import type { ConversationRow, OwnAiConversationsOptions } from "./types";

export interface TurnStartContext {
  options: OwnAiConversationsOptions;
  chosenModes: Map<string, string>;
  ownModes: Map<string, string>;
  running: Map<string, Running>;
  sessions: ReturnType<typeof createConversationSessions>;
  checkNumberings: Map<string, Map<string, CheckNumbering>>;
  askingFrom: Set<{ clientId: string; gone: boolean }>;
  readonly askNow: (
    input: NoteRequestInput,
    mindId: string,
    askedIn: () => string | null,
    narrow?: SingleSentenceCheckScope,
  ) => Promise<NoteRequestStart>;
  readonly converse: (turn: ConverseTurn) => Promise<void>;
  readonly heldUnsent: (conversationId: string, only?: (each: Held) => boolean) => boolean;
  readonly endTurn: (
    turn: { conversationId: string; mindId: string; pairingId: string; turnId: string },
    outcome: Pick<NoteTurnEvent, "state" | "problem">,
    rest?: Partial<Omit<NoteTurnEvent, "state" | "problem">>,
    usage?: {
      program: AiProgram;
      startedAt: string;
      wroteNote: boolean;
      madeNote: boolean;
      carriedCitations: boolean;
    },
    runRecord?: TurnRunRecord,
    waitingRequests?: ReadonlySet<string>,
    recordLastEnded?: boolean,
    meetingWrite?: noteAskPurpose.MeetingWriteAccumulator,
    checkedThisNote?: boolean,
    documentsReadable?: boolean,
  ) => NoteTurnEvent | null;
  readonly toldHeld: (conversationId: string) => void;
}

export function createTurnStart(ctx: TurnStartContext) {
  const { options, chosenModes, ownModes, running, sessions, checkNumberings, askingFrom } = ctx;

  const notePromptDisclosures = (
    conversationId: string,
    meeting: OwnAiLiveMeeting | null,
    folder: AgentNoteFolderParts | null = null,
  ) => {
    if (meeting) {
      if (
        typeof meeting.documentId === "string" &&
        meeting.documentId !== "" &&
        !isLibraryDocumentId(meeting.documentId)
      ) {
        sessions.noteRead(conversationId, [meeting.documentId]);
      } else if (
        !meeting.stopped &&
        (meeting.transcript !== null || meeting.unconfirmed.some((each) => each.text.trim() !== ""))
      ) {
        sessions.markUnknown(conversationId);
      }
    }
    if (folder?.unreadDocumentIds && folder.unreadDocumentIds.length > 0) {
      sessions.noteRead(
        conversationId,
        folder.unreadDocumentIds.filter((id) => id !== "" && !isLibraryDocumentId(id)),
      );
    }
  };
  const checkNumberingFor = (conversationId: string, targetMindId: string): CheckNumbering => {
    let byMind = checkNumberings.get(conversationId);
    if (!byMind) {
      byMind = new Map();
      checkNumberings.set(conversationId, byMind);
    }
    let numbering = byMind.get(targetMindId);
    if (!numbering) {
      numbering = newCheckNumbering();
      byMind.set(targetMindId, numbering);
    }
    return numbering;
  };
  async function ask(input: NoteRequestInput): Promise<NoteRequestStart> {
    if (!isRecord(input)) throw new InvalidInputError({ key: "error.agent.askRequest" });
    const mindId = words(input.mindId, 200);
    const clientId = input.clientId === undefined ? "" : words(input.clientId, 200);
    const from = clientId === "" ? null : { clientId, gone: false };
    if (from) askingFrom.add(from);
    try {
      return await ctx.askNow(input, mindId, () => (from && !from.gone ? from.clientId : null));
    } finally {
      if (from) askingFrom.delete(from);
    }
  }
  const resolveLiveRevise = (
    targetMindId: string,
    candidate: NoteReviseProposal | undefined,
  ): NoteReviseProposal | undefined =>
    liveReviseProposal(options.mindBlocks, targetMindId, candidate);

  /** Runs the conversation for a request recorded as working. */
  function begin(first: {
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
    aborted?: true;
    checkAtSend?: OwnAiNoteCheck;
  }): Running {
    const { mindId, pairing, conversation } = first;
    const stop = new RunStop();
    if (first.aborted) stop.abort();
    const startedAt = options.now();
    let initialTracked = options.usageEnabled?.() ?? true;
    const live: Live = {
      turnId: () => first.turnId,
      questions: () => [],
      answer: () => undefined,
      now: () => null,
      send: () => undefined,
      takeBack: () => null,
      told: () => undefined,
      unsent: () => false,
      checkDocSaved: () => undefined,
      runRecord: () => undefined,
      landed: () => ({
        reply: "",
        applied: [],
        waiting: [],
        made: [],
        noteChanges: [],
        waitingRequests: new Set(),
      }),
      usage: () => ({
        startedAt,
        wroteNote: false,
        madeNote: false,
        carriedCitations: false,
        tracked: initialTracked,
      }),
      clearUsage: () => {
        initialTracked = false;
      },
    };
    const checkAtSend = first.checkAtSend ?? options.checkInProgress?.(mindId);
    const client = clientOf(pairing) ?? "claude-code";
    const store = selectConversationTraceStore(
      client,
      options.requestTraces,
      options.traceAllPrograms,
    );
    const trace = createRequestTraceChannel(
      {
        log: options.log,
        ...(store && { store }),
        conversationId: conversation.id,
        program: client,
        mode: chosenModes.get(conversation.id) ?? ownModes.get(conversation.id) ?? "default",
      },
      first.turnId,
      stop.signal,
    );
    const ended = ctx
      .converse({ ...first, stop, live, checkAtSend, trace })
      .catch((error: unknown) => {
        trace?.close("failed", traceError(error));
        // Whatever went wrong, the request doesn't stay working: the User can send it again, and
        // each sent or held meanwhile too. An earlier request already ended keeps its reply and state (#3815).
        options.log.warn("agents.ownAiConversation.broke", {
          error: error instanceof Error ? error.name : "unknown",
        });
        if (running.get(conversation.id)?.live === live) running.delete(conversation.id);
        const dropped = live.unsent();
        const heldDropped = !running.has(conversation.id) && ctx.heldUnsent(conversation.id);
        if (options.lifetime.aborted) return;
        const openId = live.turnId();
        if (openId !== null) {
          const snapshot = live.usage();
          const record = live.runRecord();
          const landed = live.landed();
          ctx.endTurn(
            { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId: openId },
            { state: "failed", problem: "failed" },
            {
              reply: landed.reply,
              applied: landed.applied,
              waiting: landed.waiting,
              made: landed.made,
              noteChanges: landed.noteChanges,
              ...(record
                ? {
                    steps: record.steps.map((step) => ({ ...step })),
                    workedMs: Math.max(0, Math.round(record.workedMs)),
                    reading: record.reading,
                  }
                : {}),
            },
            snapshot.tracked && (options.usageEnabled?.() ?? true)
              ? {
                  program: aiProgramOf(pairing.client),
                  startedAt: snapshot.startedAt,
                  wroteNote: snapshot.wroteNote,
                  madeNote: snapshot.madeNote,
                  carriedCitations: snapshot.carriedCitations,
                }
              : undefined,
            record,
            landed.waitingRequests,
          );
        } else if (dropped || heldDropped) {
          ctx.toldHeld(conversation.id);
        }
      });
    const run: Running = { pairing, conversationId: conversation.id, mindId, stop, ended, live };
    running.set(conversation.id, run);
    return run;
  }

  return {
    notePromptDisclosures,
    checkNumberingFor,
    ask,
    resolveLiveRevise,
    begin,
  };
}
