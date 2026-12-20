import { recordOwnAiTurnUses } from "../../aiUseStatement/ownAiTurns";
import type { NoteTurnEvent } from "../../api";
import { conversationRequestOutcome } from "../../ownAiUsage";
import type { Database } from "../../storage";
import { type AiProgram, durationBand } from "../../usageEvents";
import * as convFiles from "../conversationFilesTurn";
import * as noteAskPurpose from "../noteAskPurpose";
import { persistFinishedTurn, type StoredResultMeta } from "../ownAiTurnPersist";
import { serializeProblemDetail, serializeResultMeta } from "./problemDetail";
import { tokensOfReply } from "./replyCitations";
import type { TurnRunRecord } from "./runtimeTypes";
import type { OwnAiConversationsOptions, StoredProblemDetail } from "./types";

export interface EndTurnContext {
  options: OwnAiConversationsOptions;
  db: Database;
  askers: Map<string, string>;
  windowless: Set<string>;
  lastEnded: Map<string, NoteTurnEvent>;
  readonly heldIds: (conversationId: string) => string[];
}

export function createEndTurn(ctx: EndTurnContext) {
  const { options, db, askers, windowless, lastEnded } = ctx;

  /**
   * Ends a turn: its record, and every window told. Not while IncarnaMind quits, when the database
   * may be closing: its next start settles the turn.
   */
  const endTurn = (
    turn: { conversationId: string; mindId: string; pairingId: string; turnId: string },
    outcome: Pick<NoteTurnEvent, "state" | "problem">,
    rest: Partial<Omit<NoteTurnEvent, "state" | "problem">> = {},
    usage?: {
      program: AiProgram;
      startedAt: string;
      wroteNote: boolean;
      madeNote: boolean;
      carriedCitations: boolean;
    },
    runRecord?: TurnRunRecord,
    waitingRequests?: ReadonlySet<string>,
    recordLastEnded = true,
    meetingWrite?: noteAskPurpose.MeetingWriteAccumulator,
    checkedThisNote = false,
    documentsReadable = false,
  ): NoteTurnEvent | null => {
    if (options.lifetime.aborted) return null;
    const { reply, citations, storedCitations, newest } = convFiles.resolveTurnReply(
      options,
      rest.reply,
      turn.pairingId,
      turn.mindId,
      tokensOfReply,
      turn.conversationId,
      rest.newest,
    );
    // Only immediate applied changes in this turn's Note count as "Changed N paragraphs": waiting
    // Proposals elsewhere or here are never called "Changed" (#3731).
    const appliedHere = (rest.applied ?? []).filter(
      (each) => each.mindId === turn.mindId && !(waitingRequests?.has(each.request) ?? false),
    );
    const changedCount = Math.max(
      0,
      appliedHere.reduce((sum, each) => sum + each.changed + each.added, 0),
    );
    const noteChanges = rest.noteChanges ?? [];
    const pairingClient = options.agentClient?.(turn.pairingId) ?? undefined;
    const problemDetail: StoredProblemDetail | null =
      outcome.problem !== null
        ? {
            agent: options.agentName(turn.pairingId),
            ...(pairingClient && { client: pairingClient }),
            ...(rest.limit && { limit: rest.limit }),
            ...(rest.versions && { versions: rest.versions }),
          }
        : null;
    const madeList = rest.made ?? [];
    const waitingList = rest.waiting ?? [];
    const resultMeta: StoredResultMeta | null =
      madeList.length > 0 || waitingList.length > 0 || newest !== undefined
        ? {
            ...(madeList.length > 0 && { made: madeList }),
            ...(waitingList.length > 0 && { waiting: waitingList }),
            ...(newest !== undefined && { newest }),
          }
        : null;
    const autoSeen =
      outcome.state === "stopped" &&
      changedCount === 0 &&
      madeList.length === 0 &&
      waitingList.length === 0
        ? options.now()
        : null;
    try {
      const turnModel = rest.model ?? null;
      const outcomeKind =
        outcome.state === "failed" ? "failed" : outcome.state === "stopped" ? "stopped" : "landed";
      persistFinishedTurn(db, {
        turnId: turn.turnId,
        outcome: outcomeKind,
        problem: outcome.problem,
        problemDetailJson: serializeProblemDetail(problemDetail),
        resultMetaJson: serializeResultMeta(resultMeta),
        seenAt: autoSeen,
        reply,
        replyCitations: storedCitations,
        mode: rest.mode ?? null,
        turnModel,
        changedCount,
        noteChanges,
        endedAtAsk: rest.endedAtAsk === true,
        ...(runRecord && { runRecord }),
        now: options.now(),
      });
      recordOwnAiTurnUses(
        options.recordAiUse,
        turn.mindId,
        options.agentName(turn.pairingId),
        turnModel,
        { outcome: outcomeKind, problem: outcome.problem },
        reply,
        rest,
        changedCount,
        noteChanges,
        (error) =>
          options.log.warn("agents.ownAiConversation.aiUseFailed", {
            error: error instanceof Error ? error.name : "unknown",
          }),
        checkedThisNote,
        documentsReadable,
      );
      noteAskPurpose.notifyMeetingNotesTurnEnd(
        db,
        options.onMeetingNotesTurnEnd,
        turn,
        changedCount,
        noteChanges,
        meetingWrite,
      );
      if (options.outputs) {
        options.outputs.setTurnModel(turn.turnId, turnModel);
        const agent = options.agentName(turn.pairingId);
        for (const entry of noteChanges) {
          if (!entry.mindId) continue;
          options.outputs.recordNoteOutput({
            turnId: turn.turnId,
            conversationId: turn.conversationId,
            mindId: entry.mindId,
            title: entry.title || options.titleOf(entry.mindId),
            pairingId: turn.pairingId,
            agent,
            model: turnModel,
            created: Boolean(entry.created),
            changedCount: Math.max(0, entry.changed + entry.added),
            waitingCount: Math.max(0, entry.waiting),
            firstBlockId: entry.blockIds[0] ?? null,
            requests: entry.requests,
            snapshot: options.noteSnapshot?.(entry.mindId) ?? null,
          });
        }
      }
      const { newest: _rawNewest, ...restBase } = rest;
      const told: NoteTurnEvent = {
        ...turn,
        doing: null,
        startedAt: options.now(),
        applied: [],
        waiting: [],
        made: [],
        fresh: false,
        renewed: false,
        quiet: false,
        model: null,
        steps: [],
        documentsFound: 0,
        questions: [],
        mode: null,
        modeNew: false,
        queued: [],
        held: ctx.heldIds(turn.conversationId),
        askedIn: askers.get(turn.turnId) ?? null,
        ...(runRecord && {
          workedMs: Math.max(0, Math.round(runRecord.workedMs)),
          reading: runRecord.reading,
        }),
        ...restBase,
        ...(newest !== undefined && { newest }),
        ...outcome,
        reply,
        citations,
        checkDoc: null,
      };
      askers.delete(turn.turnId);
      windowless.delete(turn.turnId);
      if (recordLastEnded) lastEnded.set(turn.conversationId, told);
      options.turned(told);
      options.changed?.(turn.conversationId);
      if (usage) {
        const endState =
          outcome.state === "failed"
            ? "failed"
            : outcome.state === "stopped"
              ? "stopped"
              : "landed";
        const elapsedMs = Math.max(0, Date.parse(options.now()) - Date.parse(usage.startedAt));
        options.onTurnEnded?.({
          where: "note_conversation",
          program: usage.program,
          outcome: conversationRequestOutcome(endState, outcome.problem),
          duration: durationBand(elapsedMs),
          wrote_note: usage.wroteNote,
          made_note: usage.madeNote,
          carried_citations: usage.carriedCitations || citations.length > 0,
        });
      }
      return told;
    } catch (error) {
      options.log.warn("agents.ownAiConversation.endFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return null;
    }
  };

  return { endTurn };
}
