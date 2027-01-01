import type { AgentPairing, NoteAnswer, NoteDraftSnapshot, NoteTurnEvent } from "../../api";
import type { NoteTouch } from "../../noteTouches";
import type { Database } from "../../storage";
import { activeHeldIds, deferredSendNowIds, markHeldUnsent, unholdFromMap } from "../heldEdit";
import type * as noteChoices from "../notePendingChoices";
import { NOTE_DELETED_STOP, type USER_STOP } from "../runStop";
import type { createStreamedDrafts } from "../streamedDrafts";
import type { Held, Preflighting, Running, SentMeta } from "./runtimeTypes";
import type { OwnAiConversationsOptions } from "./types";

export interface TurnEventsContext {
  options: OwnAiConversationsOptions;
  db: Database;
  running: Map<string, Running>;
  preflighting: Map<string, Preflighting>;
  held: Map<string, Held[]>;
  askers: Map<string, string>;
  windowless: Set<string>;
  askingFrom: Set<{ clientId: string; gone: boolean }>;
  lastEnded: Map<string, NoteTurnEvent>;
  drafts: ReturnType<typeof createStreamedDrafts>;
  checking: Map<string, Set<AbortController>>;
  pendingModes: Map<string, Map<string, string>>;
  pendingModels: Map<string, Map<string, noteChoices.PendingModelEntry>>;
  readonly nextHeld: (conversationId: string) => void;
}

export function createTurnEvents(ctx: TurnEventsContext) {
  const {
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
  } = ctx;

  const heldIds = (conversationId: string) => activeHeldIds(held.get(conversationId));
  const unhold = (conversationId: string, turnId: string): Held | null =>
    unholdFromMap(held, conversationId, turnId);
  const preflightEvent = (p: Preflighting, rest: Partial<NoteTurnEvent> = {}): NoteTurnEvent => ({
    conversationId: p.conversationId,
    mindId: p.mindId,
    turnId: p.turnId,
    pairingId: p.pairing.id,
    state: "working",
    doing: null,
    problem: null,
    reply: "",
    citations: [],
    checkDoc: null,
    startedAt: p.startedAt,
    applied: [],
    waiting: [],
    made: [],
    laterOnly: false,
    quiet: false,
    model: null,
    steps: [],
    documentsFound: 0,
    questions: [],
    mode: null,
    modeNew: false,
    queued: deferredSendNowIds(held.get(p.conversationId)),
    held: heldIds(p.conversationId),
    askedIn: askers.get(p.turnId) ?? null,
    ...rest,
  });
  /**
   * No run can take the conversation's held messages now, or those `only` picks: each is kept as
   * never sent, and the conversation told changed, so a Note's Check waiting there ends (#4343).
   * Whether there was one, which the windows must then hear of. If that can't be written, they stay
   * held, and none goes by itself: Send now, Edit and Discard still reach each.
   */
  const heldUnsent = (conversationId: string, only: (each: Held) => boolean = () => true) =>
    markHeldUnsent(
      {
        db,
        now: options.now,
        log: options.log,
        aborted: options.lifetime.aborted,
        held,
        unhold,
        cleanup: (id) => {
          askers.delete(id);
          windowless.delete(id);
        },
        ...(options.changed && { changed: options.changed }),
      },
      conversationId,
      only,
    );
  /** Every window hears again of the conversation's last end, as it is now. */
  const tellEndAgain = (again: NoteTurnEvent) => {
    if (options.lifetime.aborted) return;
    lastEnded.set(again.conversationId, again);
    try {
      options.turned(again);
    } catch (error) {
      options.log.warn("agents.ownAiConversation.eventFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  };
  /**
   * Every window hears at once of the conversation's held messages as they are now: through its
   * running request, or the end of its last one when none runs.
   */
  const toldHeld = (conversationId: string) => {
    const run = running.get(conversationId);
    if (run) {
      run.live.told();
      return;
    }
    const preflight = preflighting.get(conversationId);
    if (preflight && !preflight.stop.signal.aborted) {
      if (!options.lifetime.aborted) {
        try {
          options.turned(preflightEvent(preflight));
        } catch (error) {
          options.log.warn("agents.ownAiConversation.eventFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      return;
    }
    const last = lastEnded.get(conversationId);
    if (last) tellEndAgain({ ...last, queued: [], held: heldIds(conversationId) });
  };
  const stop = (key: string, reason?: typeof USER_STOP | typeof NOTE_DELETED_STOP) => {
    drafts.clearConversation(key);
    const run = running.get(key);
    if (run) run.stop.abort(reason);
    const preflight = preflighting.get(key);
    if (preflight) preflight.stop.abort();
    for (const each of preflighting.values()) {
      if (each.mindId === key) each.stop.abort();
    }
    for (const each of checking.get(key) ?? []) each.abort();
  };

  /** Stops any running or starting answer for `mindId` and marks its queued turns unsent. */
  const stopMind = (mindId: string): void => {
    for (const [conversationId, run] of running) {
      if (run.mindId === mindId) {
        drafts.clearConversation(conversationId);
        run.stop.abort(NOTE_DELETED_STOP);
      }
      run.live.unsent(mindId);
    }
    for (const preflight of preflighting.values()) {
      if (preflight.mindId === mindId) preflight.stop.abort();
    }
    for (const each of checking.get(mindId) ?? []) each.abort();
    for (const [conversationId, entries] of held) {
      if (!entries.some((each) => each.mindId === mindId)) continue;
      if (heldUnsent(conversationId, (each) => each.mindId === mindId)) toldHeld(conversationId);
    }
  };

  /**
   * Resolves which `sent` turns carry on after a run ends. When the run's own Note was deleted or
   * left reach, surviving Notes' Send-now requests move back to the front of `held` so they start
   * through the full preflight path (`nextHeld` -> `startHeld` -> `preflightThenBegin`).
   */
  const carryTurns = <
    T extends SentMeta & { turnId: string; words: string; mindId: string },
  >(input: {
    conversationId: string;
    mindId: string;
    pairing: AgentPairing;
    model: string | undefined;
    goesOn: boolean;
    noteDeleted: boolean;
    sent: T[];
  }): { next: T[]; heldCleared: boolean } => {
    const { conversationId, mindId, pairing, model, goesOn, noteDeleted, sent } = input;
    const blocked = (each: { mindId: string }) => options.heldBack(pairing, each.mindId) !== null;
    if (!goesOn || options.lifetime.aborted) {
      return { next: [], heldCleared: heldUnsent(conversationId) };
    }
    if (noteDeleted || blocked({ mindId })) {
      const heldCleared = heldUnsent(conversationId, blocked);
      const kept = sent.filter((each) => each.mindId !== mindId && !blocked(each));
      if (kept.length > 0) {
        for (const each of kept) sent.splice(sent.indexOf(each), 1);
        const list = held.get(conversationId) ?? [];
        list.unshift(
          ...kept.map((each) => ({
            ...each,
            conversationId,
            pairing,
            model,
            editors: new Set<string>(),
            sendNowOnStart: true as const,
          })),
        );
        held.set(conversationId, list);
      }
      return { next: [], heldCleared };
    }
    const next = sent.filter((each) => !blocked(each));
    for (const each of next) sent.splice(sent.indexOf(each), 1);
    return { next, heldCleared: false };
  };

  const markSentUnsent = (conversationId: string, ids: readonly string[]): boolean => {
    if (ids.length === 0 || options.lifetime.aborted) return ids.length > 0;
    try {
      db.run(
        `UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ?
         WHERE outcome = 'waiting' AND id IN (SELECT value FROM json_each(?))`,
        [options.now(), JSON.stringify(ids)],
      );
    } catch (error) {
      options.log.warn("agents.ownAiConversation.unsentNotKept", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    options.changed?.(conversationId);
    return true;
  };

  return {
    preflightEvent,
    heldIds,
    unhold,
    heldUnsent,
    markSentUnsent,
    carryTurns,
    toldHeld,
    tellEndAgain,
    stop,
    stopMind,
    /** The conversation's running request as it is now, for a window opened while it runs; null for none. */
    now(conversationId: string): NoteTurnEvent | null {
      const active = running.get(conversationId)?.live.now();
      if (active) return active;
      const preflight = preflighting.get(conversationId);
      return preflight ? preflightEvent(preflight) : null;
    },
    activeConversationIds: (): ReadonlySet<string> =>
      new Set([...running.keys(), ...preflighting.keys(), ...held.keys()]),
    /** Every request currently running in any own-AI conversation, for a window opening mid-run (#3731). */
    runningTurns(): NoteTurnEvent[] {
      const active: NoteTurnEvent[] = [];
      for (const run of running.values()) {
        const current = run.live.now();
        if (current) active.push(current);
      }
      for (const preflight of preflighting.values()) {
        if (!running.has(preflight.conversationId)) active.push(preflightEvent(preflight));
      }
      return active;
    },
    /** Clears the streamed drafts on a Note that its latest change leaves unable to land (#4392). */
    noteChanged(mindId: string, touch: NoteTouch): void {
      try {
        drafts.noteChanged(mindId, touch);
      } catch (error) {
        // The User's edit is in already; a draft not checked against it stays until its writing ends.
        console.error(`Note ${mindId}: checking its streamed drafts after an edit failed`, error);
      }
    },
    /** Whether a mode or model was chosen in the Note's box for a conversation not started yet. */
    choiceWaits(mindId: string): boolean {
      return (
        (pendingModes.get(mindId)?.size ?? 0) > 0 || (pendingModels.get(mindId)?.size ?? 0) > 0
      );
    },
    /** Every active streamed Note draft right now, for a window or Note opened mid-write (#4046). */
    noteDrafts(): NoteDraftSnapshot[] {
      return drafts.snapshots();
    },
    /** Answers what the agent asks in the conversation's running request; one no longer waiting does nothing. */
    answer(conversationId: string, questionId: string, answer: NoteAnswer): void {
      running.get(conversationId)?.live.answer(questionId, answer);
    },
    /**
     * A window closed, crashed or began again: each editor it had open is closed, as by Cancel, and
     * no request it asked has a window to apply its changes any more (#3901).
     */
    windowGone(clientId: string): void {
      for (const each of askingFrom) {
        if (each.clientId === clientId) each.gone = true;
      }
      // Ended, but not yet applied there: every window hears that no window will.
      for (const last of [...lastEnded.values()]) {
        if (last.askedIn === clientId) tellEndAgain({ ...last, askedIn: null });
      }
      const left = new Set<string>();
      for (const [turnId, asker] of askers) {
        if (asker !== clientId) continue;
        askers.delete(turnId);
        windowless.add(turnId);
        left.add(turnId);
      }
      for (const run of running.values()) {
        const activeId = run.live.turnId();
        if (activeId !== null && left.has(activeId)) run.live.told();
      }
      for (const preflight of preflighting.values()) {
        if (!left.has(preflight.turnId) || options.lifetime.aborted) continue;
        try {
          options.turned(preflightEvent(preflight));
        } catch (error) {
          options.log.warn("agents.ownAiConversation.eventFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      for (const [conversationId, list] of [...held]) {
        if (list.filter((each) => each.editors.delete(clientId)).length === 0) continue;
        toldHeld(conversationId);
        ctx.nextHeld(conversationId);
      }
    },
    clearUsage(): void {
      for (const run of running.values()) run.live.clearUsage();
    },
  };
}
