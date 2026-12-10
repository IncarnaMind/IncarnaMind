/**
 * The Note's Check on a program with no background Check (#4343): one press asks in the Note's
 * conversation, marked as a Check so the request carries the Note's sentences, rules and Passages
 * however its words read. The window follows it as it follows a background Check, started then
 * ended, with Stop.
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
  /** Drops a request held for the conversation, which then is never sent. */
  discard(conversationId: string, turnId: string): void;
  onTurn(listener: (event: NoteTurnEvent) => void): () => void;
  /** A conversation went, or a request held for one was dropped. */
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
}

const problemOf = (problem: NoteTurnProblem | null | undefined): OwnAiCheckProblem =>
  problem === "local-mode" || problem === "taken-back" ? problem : toCheckProblem(problem);

/**
 * The program may no longer run in the Note (consent taken back, or the Note out of its reach): the
 * Check ends as a typed one does, back to Check, the turn's own line in the conversation saying why.
 */
const lostRight = (problem: NoteTurnProblem | null | undefined) =>
  problem === "access" || problem === "taken-back";

export function createConversationNoteChecks(options: ConversationNoteChecksOptions) {
  const running = new Map<string, Asked>();
  const starting = new Map<string, Promise<OwnAiCheckStart | null>>();

  const toldOf = (mindId: string, asked: Asked): OwnAiCheckStarted => ({
    mindId,
    pairing: asked.pairing,
    at: asked.at,
    conversationId: asked.conversationId,
    ...(asked.queued && { queued: true as const }),
  });

  const startedOf = (asked: Asked): OwnAiCheckStart => ({
    kind: "started",
    pairing: asked.pairing,
    conversationId: asked.conversationId,
    turnId: asked.turnId,
  });

  function follow(mindId: string, asked: Asked, early: readonly NoteTurnEvent[]): void {
    let done = false;
    const end = (outcome: OwnAiCheckEnd["outcome"], problem: OwnAiCheckProblem | null) => {
      if (done) return;
      done = true;
      offTurn();
      offChanged();
      running.delete(mindId);
      options.ended({ mindId, pairingId: asked.pairing.id, outcome, problem });
    };
    const heard = (event: NoteTurnEvent) => {
      if (event.turnId !== asked.turnId) return;
      if (event.state === "working") {
        if (!asked.queued) return;
        asked.queued = false;
        options.started(toldOf(mindId, asked));
        return;
      }
      if (event.state === "landed") end("landed", null);
      else if (event.state === "stopped" || lostRight(event.problem)) end("stopped", null);
      else end("failed", problemOf(event.problem));
    };
    // A held request dropped with its conversation, or with the consent to run it, tells no turn.
    const looked = () => {
      const turn = options.turnsForMind(mindId).find((each) => each.id === asked.turnId);
      if (!turn) end("stopped", null);
      else if (turn.outcome === "unsent") end("stopped", null);
    };
    const offTurn = options.onTurn(heard);
    const offChanged = options.onConversationsChanged(looked);
    for (const event of early) heard(event);
    const now = options.turnNow(asked.conversationId);
    if (now) heard(now);
  }

  async function begin(
    mindId: string,
    pairingId: string | undefined,
  ): Promise<OwnAiCheckStart | null> {
    const pairing = (await options.candidates(mindId)).find(
      (each) => pairingId === undefined || each.id === pairingId,
    );
    if (!pairing) return null;
    const early: NoteTurnEvent[] = [];
    const offEarly = options.onTurn((event) => early.push(event));
    let start: NoteRequestStart;
    try {
      start = await options.ask({
        mindId,
        pairingId: pairing.id,
        words: options.words(),
        purpose: { kind: "check" },
      });
    } finally {
      offEarly();
    }
    if (start.kind === "link") return null;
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
    const now = options.turnNow(start.conversationId);
    const asked: Asked = {
      pairing: start.pairing,
      conversationId: start.conversationId,
      turnId: start.turnId,
      at: options.now(),
      queued: now !== null && now.turnId !== start.turnId && now.state === "working",
    };
    running.set(mindId, asked);
    options.started(toldOf(mindId, asked));
    follow(mindId, asked, early);
    return startedOf(asked);
  }

  return {
    /**
     * Asks in the Note's conversation for its Check; null when no program of the User's takes it
     * there. A press while one is held or runs is that one.
     */
    check(mindId: string, pairingId?: string): Promise<OwnAiCheckStart | null> {
      const asked = running.get(mindId);
      if (asked) return Promise.resolve(startedOf(asked));
      const pending = starting.get(mindId);
      if (pending) return pending;
      const started = begin(mindId, pairingId).finally(() => starting.delete(mindId));
      starting.set(mindId, started);
      return started;
    },
    stop(mindId: string): void {
      const asked = running.get(mindId);
      if (!asked) return;
      if (options.turnNow(asked.conversationId)?.turnId === asked.turnId) {
        options.stop(asked.conversationId);
      } else {
        options.discard(asked.conversationId, asked.turnId);
      }
    },
    running(): OwnAiCheckStarted[] {
      return [...running].map(([mindId, asked]) => toldOf(mindId, asked));
    },
  };
}
