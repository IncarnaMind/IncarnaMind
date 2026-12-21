/**
 * The Note's Check on a program with no background Check (#4343): one press asks in the Note's
 * conversation, marked as a Check so the request carries the Note's sentences, rules and Passages
 * however its words read. Which turn is the Note's Check, and how it stands, is kept here alone: a
 * request marked as a Check, asked by any route, is the Note's Check, and every window shows what
 * this tells of it, started then ended, with Stop.
 */
import type {
  AgentPairing,
  NoteRequestInput,
  NoteRequestStart,
  NoteTurn,
  NoteTurnEvent,
  NoteTurnProblem,
  OwnAiCheckEnd,
  OwnAiCheckProblem,
  OwnAiCheckStart,
  OwnAiCheckStarted,
} from "../api";
import { toCheckProblem } from "./ownCheckProblems";

export interface ConversationNoteChecksOptions {
  /** The programs that can take the Note's Check in its conversation, the one to use first. */
  candidates(mindId: string): Promise<AgentPairing[]>;
  ask(input: NoteRequestInput): Promise<NoteRequestStart>;
  /** The request as the User reads it in the conversation, in the interface language. */
  words(): string;
  turnNow(conversationId: string): NoteTurnEvent | null;
  turnsForMind(mindId: string): NoteTurn[];
  stop(conversationId: string): void;
  /** Takes back a request its program has not taken, held or sent into a run; whether it did. */
  discard(conversationId: string, turnId: string): boolean;
  onTurn(listener: (event: NoteTurnEvent) => void): () => void;
  /** A conversation went, or a request held for one was dropped or changed. */
  onConversationsChanged(listener: () => void): () => void;
  started(event: OwnAiCheckStarted): void;
  ended(end: OwnAiCheckEnd): void;
  now(): string;
}

interface Asked {
  pairing: AgentPairing;
  conversationId: string;
  turnId: string;
  at: string;
  /** Its request waits behind another of the conversation's, which still runs. */
  queued: boolean;
  unfollow(): void;
}

type Outcome = Pick<OwnAiCheckEnd, "outcome" | "problem">;

const STOPPED: Outcome = { outcome: "stopped", problem: null };

const problemOf = (problem: NoteTurnProblem | null | undefined): OwnAiCheckProblem =>
  problem === "local-mode" || problem === "taken-back" ? problem : toCheckProblem(problem);

/**
 * The program may no longer run in the Note (consent taken back, or the Note out of its reach): the
 * Check ends as a typed one does, back to Check, the turn's own line in the conversation saying why.
 */
const lostRight = (problem: NoteTurnProblem | null | undefined) =>
  problem === "access" || problem === "taken-back";

const outcomeOf = (event: NoteTurnEvent): Outcome | null => {
  if (event.state === "working") return null;
  if (event.state === "landed") return { outcome: "landed", problem: null };
  if (event.state === "stopped" || lostRight(event.problem)) return STOPPED;
  return { outcome: "failed", problem: problemOf(event.problem) };
};

export const isCheckRequest = (input: Pick<NoteRequestInput, "purpose"> | undefined): boolean =>
  input?.purpose?.kind === "check";

export function createConversationNoteChecks(options: ConversationNoteChecksOptions) {
  const running = new Map<string, Asked>();
  const starting = new Map<string, Promise<OwnAiCheckStart | null>>();
  /** Notes whose Check was stopped while its press still chose a program or asked. */
  const stopping = new Set<string>();

  const toldOf = (mindId: string, asked: Asked): OwnAiCheckStarted => ({
    mindId,
    pairing: asked.pairing,
    at: asked.at,
    conversationId: asked.conversationId,
    ...(asked.queued && { queued: true as const }),
  });

  /** Dropped with its conversation or the consent to run it, or edited into another question. */
  const gone = (mindId: string, turnId: string): boolean => {
    const turn = options.turnsForMind(mindId).find((each) => each.id === turnId);
    return !turn || turn.outcome === "unsent" || turn.purpose?.kind !== "check";
  };

  function end(mindId: string, asked: Asked, outcome: Outcome): void {
    if (running.get(mindId) !== asked) return;
    asked.unfollow();
    running.delete(mindId);
    options.ended({ mindId, pairingId: asked.pairing.id, ...outcome });
  }

  /** From now `asked` is the Note's Check, told to every window and followed to its end. */
  function follow(mindId: string, asked: Asked, early: readonly NoteTurnEvent[]): void {
    running.get(mindId)?.unfollow();
    running.set(mindId, asked);
    options.started(toldOf(mindId, asked));
    const heard = (event: NoteTurnEvent) => {
      if (event.turnId !== asked.turnId) return;
      const outcome = outcomeOf(event);
      if (outcome) end(mindId, asked, outcome);
      else if (asked.queued) {
        asked.queued = false;
        options.started(toldOf(mindId, asked));
      }
    };
    const looked = () => {
      if (gone(mindId, asked.turnId)) end(mindId, asked, STOPPED);
    };
    const offTurn = options.onTurn(heard);
    const offChanged = options.onConversationsChanged(looked);
    asked.unfollow = () => {
      offTurn();
      offChanged();
    };
    for (const event of early) heard(event);
    const now = options.turnNow(asked.conversationId);
    if (now) heard(now);
    if (running.get(mindId) === asked) looked();
  }

  function stopTurn(conversationId: string, turnId: string): void {
    if (options.turnNow(conversationId)?.turnId === turnId) options.stop(conversationId);
    else if (!options.discard(conversationId, turnId)) options.stop(conversationId);
  }

  /**
   * Asks a request marked as a Check; the turn it went in is the Note's Check from then, unless its
   * press was stopped meanwhile, when it is stopped at once. Whether it is followed.
   */
  async function askAsCheck(
    input: NoteRequestInput,
  ): Promise<{ start: NoteRequestStart; followed: boolean }> {
    const early: NoteTurnEvent[] = [];
    const offEarly = options.onTurn((event) => early.push(event));
    let start: NoteRequestStart;
    try {
      start = await options.ask(input);
    } finally {
      offEarly();
    }
    if (start.kind !== "started" && start.kind !== "sent") return { start, followed: false };
    const { conversationId, turnId } = start;
    const mine = early.filter((event) => event.turnId === turnId);
    const outcomes = mine.map(outcomeOf);
    if (stopping.has(input.mindId)) {
      if (outcomes.every((outcome) => outcome === null)) stopTurn(conversationId, turnId);
      return { start, followed: false };
    }
    // Stopped before it ran, as in its preflight: nothing to tell, the conversation says why.
    if (outcomes.includes(STOPPED)) return { start, followed: false };
    const now = options.turnNow(conversationId);
    const asked: Asked = {
      pairing: start.pairing,
      conversationId,
      turnId,
      at: options.now(),
      queued: now !== null && now.turnId !== turnId && now.state === "working",
      unfollow: () => undefined,
    };
    follow(input.mindId, asked, mine);
    return { start, followed: true };
  }

  async function begin(
    mindId: string,
    pairingId: string | undefined,
    again: boolean,
    allDocuments: boolean,
  ): Promise<OwnAiCheckStart | null> {
    const pairing = (await options.candidates(mindId)).find(
      (each) => pairingId === undefined || each.id === pairingId,
    );
    if (stopping.has(mindId)) return { kind: "stopped" };
    if (!pairing) return null;
    // While a request of another Note runs in the conversation, the Check waits behind it there, as
    // a typed one does: the conversation is the User's across Notes (ADR-0034).
    const { start, followed } = await askAsCheck({
      mindId,
      pairingId: pairing.id,
      words: options.words(),
      purpose: {
        kind: "check",
        ...(again && { again: true }),
        ...(allDocuments && { allDocuments: true }),
      },
      intoRunning: true,
    });
    if (start.kind === "link") return stopping.has(mindId) ? { kind: "stopped" } : null;
    if (start.kind === "problem") {
      return {
        kind: "problem",
        pairing: start.pairing,
        problem: problemOf(start.problem),
        ...(start.versions && { versions: start.versions }),
      };
    }
    if (start.kind === "busy")
      return { kind: "problem", pairing: start.pairing, problem: "failed" };
    if (!followed) return { kind: "stopped" };
    return {
      kind: "started",
      pairing: start.pairing,
      conversationId: start.conversationId,
      turnId: start.turnId,
    };
  }

  return {
    /**
     * Asks in the Note's conversation for its Check; null when no program of the User's takes it
     * there. A press while one is held or runs is that one. `again` judges every sentence again.
     */
    check(
      mindId: string,
      pairingId?: string,
      again = false,
      allDocuments = false,
    ): Promise<OwnAiCheckStart | null> {
      const asked = running.get(mindId);
      if (asked) {
        return Promise.resolve({
          kind: "started",
          pairing: asked.pairing,
          conversationId: asked.conversationId,
          turnId: asked.turnId,
        });
      }
      const pending = starting.get(mindId);
      if (pending) return pending;
      const started = begin(mindId, pairingId, again, allDocuments).finally(() => {
        starting.delete(mindId);
        stopping.delete(mindId);
      });
      starting.set(mindId, started);
      return started;
    },
    /** A request marked as a Check asked from the conversation, such as Try again there. */
    ask: async (input: NoteRequestInput): Promise<NoteRequestStart> =>
      (await askAsCheck(input)).start,
    stop(mindId: string): void {
      const asked = running.get(mindId);
      if (asked) stopTurn(asked.conversationId, asked.turnId);
      else if (starting.has(mindId)) stopping.add(mindId);
    },
    running(): OwnAiCheckStarted[] {
      return [...running].map(([mindId, asked]) => toldOf(mindId, asked));
    },
  };
}
