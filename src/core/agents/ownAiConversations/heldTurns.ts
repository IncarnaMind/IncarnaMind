import type {
  AgentPairing,
  NoteComposedRequest,
  NoteFixRequest,
  NoteHeldEditInput,
  NoteQuoteCheck,
  NoteRequestStart,
  RestoreDiscardedResult,
} from "../../api";
import { InvalidInputError, TranslatableError } from "../../errors";
import type { Database } from "../../storage";
import { editHeldMessage, pickNextHeld, sendNowHeldMessage } from "../heldEdit";
import { syncFixRequestInDb } from "../noteAskFix";
import * as noteAskPurpose from "../noteAskPurpose";
import * as noteAskRefusal from "../noteAskRefusal";
import { restoreDiscardedTurn } from "../noteAskRestore";
import type { createNoteRequestSizing } from "../noteAskSizing";
import type { OwnAiLiveMeeting } from "../noteRequestPrompt";
import { discardTurn } from "../ownAiTurnPersist";
import { clientOf, MAX_WORDS, words } from "./constants";
import type { Held, Preflighting, PreflightStart, Running } from "./runtimeTypes";
import type { ConversationRow, OwnAiConversationsOptions } from "./types";

export interface HeldTurnsContext {
  options: OwnAiConversationsOptions;
  db: Database;
  running: Map<string, Running>;
  preflighting: Map<string, Preflighting>;
  held: Map<string, Held[]>;
  askers: Map<string, string>;
  windowless: Set<string>;
  formatOrCheckTurn: ReturnType<typeof createNoteRequestSizing>["formatOrCheckTurn"];
  readonly unhold: (conversationId: string, turnId: string) => Held | null;
  readonly toldHeld: (conversationId: string) => void;
  readonly isDeleting: (conversationId: string) => boolean;
  readonly conversationById: (conversationId: string) => ConversationRow | null;
  readonly heldUnsent: (conversationId: string, only?: (each: Held) => boolean) => boolean;
  readonly preflightThenBegin: (start: PreflightStart) => Promise<NoteRequestStart>;
}

export function createHeldTurns(ctx: HeldTurnsContext) {
  const { options, db, running, preflighting, held, askers, windowless, formatOrCheckTurn } = ctx;

  const prepareQueuedTurn = (
    conversationId: string,
    entry: {
      turnId: string;
      mindId: string;
      words: string;
      fix?: NoteFixRequest;
      composed?: NoteComposedRequest;
      quoteCheck?: NoteQuoteCheck;
      purpose?: noteAskPurpose.NoteRequestPurpose;
      meetingTemplate?: OwnAiLiveMeeting["template"];
    },
    pairing: AgentPairing,
    fromHeld: boolean,
  ) =>
    noteAskRefusal.prepareOrRefuseQueuedTurn({
      db,
      log: options.log,
      now: options.now,
      agent: options.agentName(pairing.id),
      client: options.agentClient?.(pairing.id) ?? clientOf(pairing) ?? undefined,
      turnId: entry.turnId,
      prepare: () =>
        formatOrCheckTurn(
          pairing,
          entry.mindId,
          entry.words,
          entry.fix,
          {
            isMeetingNotes: noteAskPurpose.isMeetingNotesPurpose(entry.purpose),
            meetingTemplate: entry.meetingTemplate,
            conversationId,
          },
          "",
          "",
          entry.composed,
          entry.quoteCheck,
        ),
      onRefused: () => {
        if (fromHeld) ctx.unhold(conversationId, entry.turnId);
        askers.delete(entry.turnId);
        windowless.delete(entry.turnId);
        options.changed?.(conversationId);
        ctx.toldHeld(conversationId);
      },
    });

  function deliverHeldToRun(
    conversationId: string,
    message: Held,
    run = running.get(conversationId),
  ): boolean {
    if (!run) return false;
    const prepared = prepareQueuedTurn(conversationId, message, message.pairing, true);
    if (!prepared.ok) {
      if (!prepared.kept) {
        message.stays = true;
        throw new TranslatableError({ key: "error.noteAsk.heldNotSent" });
      }
      return true;
    }
    const wordsNow = prepared.words;
    if (wordsNow !== message.words) {
      syncFixRequestInDb(db, options.now, message.turnId, message.words, wordsNow, true);
      message.words = wordsNow;
    }
    ctx.unhold(conversationId, message.turnId);
    run.live.send(message.turnId, wordsNow, message);
    return true;
  }

  /**
   * Sends a message still held as a request of its own, in a run begun now; when no run can take
   * it, the conversation's held messages are kept as never sent. False if either couldn't be
   * written: the message stays held, as it was.
   */
  function startHeld(conversationId: string, message: Held): boolean {
    if (options.lifetime.aborted || ctx.isDeleting(conversationId)) return true;
    if (running.has(conversationId) || preflighting.has(conversationId)) return false;
    const conversation = ctx.conversationById(conversationId);
    const cannot = (each: Held) =>
      options.lifetime.aborted ||
      !options.runner ||
      !clientOf(each.pairing) ||
      options.heldBack(each.pairing, each.mindId) !== null;
    if (!conversation || cannot(message)) {
      // Only the messages of a Note the program can't run in now stay unsent; the rest still go (#4343).
      if (!ctx.heldUnsent(conversationId, (each) => !conversation || cannot(each))) return false;
      ctx.toldHeld(conversationId);
      nextHeld(conversationId);
      return true;
    }
    const prepared = prepareQueuedTurn(conversationId, message, message.pairing, true);
    if (!prepared.ok) {
      if (!prepared.kept) {
        message.stays = true;
        return false;
      }
      nextHeld(conversationId);
      return true;
    }
    const wordsNow = prepared.words;
    message.words = wordsNow;
    try {
      db.run(
        "UPDATE own_ai_turns SET request = ?1, outcome = 'working', started_at = ?2, updated_at = ?2 WHERE id = ?3 AND outcome = 'waiting'",
        [wordsNow, options.now(), message.turnId],
      );
    } catch (error) {
      options.log.warn("agents.ownAiConversation.heldNotStarted", {
        turnId: message.turnId,
        error: error instanceof Error ? error.name : "unknown",
      });
      return false;
    }
    ctx.unhold(conversationId, message.turnId);
    const { runner } = options;
    const client = clientOf(message.pairing);
    if (!runner || !client) return true;
    void ctx
      .preflightThenBegin({
        runner,
        pairing: message.pairing,
        client,
        mindId: message.mindId,
        conversation,
        turnId: message.turnId,
        at: options.now(),
        stopped: new AbortController(),
        askedIn: () => askers.get(message.turnId) ?? null,
        opened: () => {},
        settled: () => {},
        verifiedInstalled: null,
        verifiedFresh: false,
        model: undefined,
        storedModel: () => message.model,
        blank: false,
        turnRequest: wordsNow,
        quote: "",
        caret: message.caret ?? "",
        ...(message.caretBlockId !== undefined && { caretBlockId: message.caretBlockId }),
        selection: null,
        scope: message.scope,
        fixAsk: message.fixAsk === true,
        fixInput: message.fix ?? null,
        composedInput: message.composed ?? null,
        effectiveQuoteCheck: message.quoteCheck,
        reviseProposal: message.reviseProposal,
        purpose: message.purpose,
        ...(message.checkAtSend && { checkAtSend: message.checkAtSend }),
        fromQueue: true,
      })
      .catch((error: unknown) => {
        options.log.warn("agents.ownAiConversation.heldNotStarted", {
          turnId: message.turnId,
          error: error instanceof Error ? error.name : "unknown",
        });
      });
    return true;
  }

  /**
   * With none of the conversation's requests running, its oldest held message goes; while that one
   * is being edited none goes, so they still go in the order sent. One whose start couldn't be
   * written stays held, its Send now there to try again; one that couldn't be kept as never sent
   * waits for the User.
   */
  function nextHeld(conversationId: string): void {
    if (
      options.lifetime.aborted ||
      running.has(conversationId) ||
      preflighting.has(conversationId) ||
      ctx.isDeleting(conversationId)
    )
      return;
    const first = pickNextHeld(held.get(conversationId) ?? []);
    if (first) startHeld(conversationId, first);
  }

  return {
    prepareQueuedTurn,
    deliverHeldToRun,
    startHeld,
    nextHeld,
    /**
     * Removes a request of the conversation that was never sent, or a message held for it or sent
     * into its run that its AI hasn't taken, which then is never sent, as a deletion to sync (#3765).
     */
    discard(conversationId: string, turnId: string): boolean {
      const at = options.now();
      const write = (waiting: boolean) =>
        discardTurn(db, options.log, { conversationId, turnId, at, waiting });
      const waiting = (held.get(conversationId) ?? []).some((each) => each.turnId === turnId);
      // One sent into its run leaves it only once its deletion is written, for a second try (#4343).
      const live = waiting ? undefined : running.get(conversationId)?.live;
      const taken = live?.takeBack(turnId, () => write(true)) ?? null;
      if (!(taken ?? write(waiting))) return false;
      options.changed?.(conversationId);
      if (!waiting && taken === null) return true;
      ctx.unhold(conversationId, turnId);
      askers.delete(turnId);
      windowless.delete(turnId);
      ctx.toldHeld(conversationId);
      // The oldest gone, the next may go now, if no request runs.
      nextHeld(conversationId);
      return true;
    },
    /**
     * Brings back a discarded "Not sent" message in its original place, for Undo (#3815).
     * Leaves the conversation's History order untouched, as `discard` does.
     */
    restoreDiscarded: (
      conversationId: string,
      turnId: string,
      restore: unknown,
    ): RestoreDiscardedResult =>
      restoreDiscardedTurn(
        {
          db,
          log: options.log,
          now: options.now,
          titleOf: options.titleOf,
          pairingIdOf: (id) => ctx.conversationById(id)?.pairing_id ?? null,
          ...(options.changed && { changed: options.changed }),
        },
        { conversationId, turnId, restore },
      ),
    /**
     * Sends a message held for the conversation at once (#3765): into the request running, as a
     * message sent into it is, its AI taking it at its next step; as a request of its own when
     * none runs. Not while its editor is open in a window: its words may still change there.
     */
    sendNow: (conversationId: string, turnId: string) =>
      sendNowHeldMessage(
        {
          held: (id) => held.get(id) ?? [],
          isPreflighting: (id) => preflighting.has(id),
          deliverToRunning: deliverHeldToRun,
          startHeld,
          onDeferredSendNow: (id) => {
            ctx.toldHeld(id);
            options.changed?.(id);
          },
        },
        conversationId,
        turnId,
      ),
    editHeld: (input: NoteHeldEditInput) =>
      editHeldMessage(
        {
          db,
          now: options.now,
          log: options.log,
          clean: (value) => {
            const kept = words(value, MAX_WORDS);
            if (kept === "") throw new InvalidInputError({ key: "error.agent.askRequest" });
            return kept;
          },
          held: (conversationId) => held.get(conversationId) ?? [],
          ...(options.changed && { changed: options.changed }),
          told: ctx.toldHeld,
          next: nextHeld,
        },
        input,
      ),
  };
}
