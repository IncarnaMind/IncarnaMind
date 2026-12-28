/**
 * The Note's Check on a program with no background Check (#4343): one press asks in the Note's
 * conversation, marked as a Check so the request carries the Note's sentences, rules and Passages
 * however its words read. Which turn is the Note's Check, and how it stands, is kept here alone: a
 * request marked as a Check, asked by any route, is the Note's Check, and every window shows what
 * this tells of it, started then ended, with Stop.
 */
import type { AskedOfCheck, CheckGoingOn } from "../answers/checks/itemTypes";
import type {
  AgentPairing,
  NoteRequestInput,
  NoteRequestStart,
  NoteTurn,
  NoteTurnEvent,
  NoteTurnProblem,
  OwnAiCheckEnd,
  OwnAiCheckProblem,
  OwnAiCheckQuiet,
  OwnAiCheckStart,
  OwnAiCheckStarted,
  ProgramQuiet,
} from "../api";
import { QUIET_MS } from "./ownAiConversations/constants";
import { toCheckProblem } from "./ownCheckProblems";
import { CHECK_QUIET_MS } from "./ownCheckQuiet";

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
  quiet(event: OwnAiCheckQuiet): void;
  /** Whether sentences of the Note still wait for a result. */
  unfinished(mindId: string): boolean;
  now(): string;
}

interface Asked {
  pairing: AgentPairing;
  conversationId: string;
  turnId: string;
  at: string;
  /** What it was asked for, for a press beside it (#5063). */
  asked: AskedOfCheck;
  ended: Promise<void>;
  isStopping(): boolean;
  stopped: boolean;
  end(): void;
  /** Its request waits behind another of the conversation's, which still runs. */
  queued: boolean;
  quiet: ProgramQuiet;
  quietTimer?: ReturnType<typeof setTimeout>;
  unfollow(): void;
}

type Outcome = Pick<OwnAiCheckEnd, "outcome" | "problem" | "marked" | "limit" | "said">;

const STOPPED: Outcome = { outcome: "stopped", problem: null };

const problemOf = (problem: NoteTurnProblem | null | undefined): OwnAiCheckProblem =>
  problem === "local-mode" || problem === "taken-back" ? problem : toCheckProblem(problem);

/**
 * The program may no longer run in the Note (consent taken back, or the Note out of its reach): the
 * Check ends as a typed one does, back to Check, the turn's own line in the conversation saying why.
 */
const lostRight = (problem: NoteTurnProblem | null | undefined) =>
  problem === "access" || problem === "taken-back";

/** Told with a turn that ran to its end: its results are the Check's. */
const RAN_WHOLE: ReadonlySet<NoteTurnProblem> = new Set<NoteTurnProblem>([
  "files-unavailable",
  "background-stopped",
]);

const saidOf = (event: NoteTurnEvent) => ({
  ...(event.limit && { limit: event.limit }),
  ...(event.said && { said: event.said }),
});

/** `unfinished`: sentences still wait, so a turn that landed what it could and broke is no whole Check (#4995). */
const outcomeOf = (event: NoteTurnEvent, unfinished: () => boolean): Outcome | null => {
  if (event.state === "working") return null;
  if (event.state === "landed") {
    return event.problem === null || RAN_WHOLE.has(event.problem) || !unfinished()
      ? { outcome: "landed", problem: null }
      : { outcome: "failed", problem: problemOf(event.problem), marked: true, ...saidOf(event) };
  }
  if (event.state === "stopped" || lostRight(event.problem)) return STOPPED;
  return { outcome: "failed", problem: problemOf(event.problem), ...saidOf(event) };
};

const askedOf = (purpose: NoteRequestInput["purpose"]): AskedOfCheck => ({
  again: purpose?.kind === "check" && purpose.again === true,
  added: false,
  allDocuments: purpose?.kind === "check" && purpose.allDocuments === true,
});

export const isCheckRequest = (input: Pick<NoteRequestInput, "purpose"> | undefined): boolean =>
  input?.purpose?.kind === "check";

export function createConversationNoteChecks(options: ConversationNoteChecksOptions) {
  const running = new Map<string, Asked>();
  const starting = new Map<
    string,
    { started: Promise<OwnAiCheckStart | null>; asked: AskedOfCheck }
  >();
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

  /** One judging every sentence again leaves the earlier results of those it didn't reach. */
  const leftOver = (mindId: string, turnId: string): boolean => {
    const purpose = options.turnsForMind(mindId).find((each) => each.id === turnId)?.purpose;
    return (purpose?.kind === "check" && purpose.again === true) || options.unfinished(mindId);
  };

  function end(mindId: string, asked: Asked, outcome: Outcome): void {
    if (running.get(mindId) !== asked) return;
    clearTimeout(asked.quietTimer);
    asked.unfollow();
    running.delete(mindId);
    asked.end();
    options.ended({ mindId, pairingId: asked.pairing.id, ...outcome });
  }

  /** From now `asked` is the Note's Check, told to every window and followed to its end. */
  function follow(mindId: string, asked: Asked, early: readonly NoteTurnEvent[]): void {
    const before = running.get(mindId);
    before?.unfollow();
    before?.end();
    running.set(mindId, asked);
    options.started(toldOf(mindId, asked));
    const tellQuiet = (quiet: ProgramQuiet) =>
      options.quiet({ mindId, pairingId: asked.pairing.id, quiet });
    /** The conversation says so sooner: the Check waits out its own minute (#4995). */
    const hush = (each: Asked, quiet: ProgramQuiet) => {
      if (quiet === each.quiet) return;
      each.quiet = quiet;
      clearTimeout(each.quietTimer);
      if (quiet === true)
        each.quietTimer = setTimeout(() => tellQuiet(true), CHECK_QUIET_MS - QUIET_MS);
      else tellQuiet(quiet);
    };
    const heard = (event: NoteTurnEvent) => {
      if (event.turnId !== asked.turnId) return;
      const outcome = outcomeOf(event, () => leftOver(mindId, event.turnId));
      hush(asked, event.quiet);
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
    const outcomes = mine.map((event) => outcomeOf(event, () => true));
    if (stopping.has(input.mindId)) {
      if (outcomes.every((outcome) => outcome === null)) stopTurn(conversationId, turnId);
      return { start, followed: false };
    }
    // Stopped before it ran, as in its preflight: nothing to tell, the conversation says why.
    if (outcomes.includes(STOPPED)) return { start, followed: false };
    const now = options.turnNow(conversationId);
    const { promise: ended, resolve: settle } = Promise.withResolvers<void>();
    const asked: Asked = {
      pairing: start.pairing,
      conversationId,
      turnId,
      at: options.now(),
      asked: askedOf(input.purpose),
      ended,
      stopped: false,
      isStopping: () => asked.stopped,
      end: () => settle(),
      queued: now !== null && now.turnId !== turnId && now.state === "working",
      quiet: false,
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
      if (pending) return pending.started;
      const started = begin(mindId, pairingId, again, allDocuments).finally(() => {
        starting.delete(mindId);
        stopping.delete(mindId);
      });
      starting.set(mindId, { started, asked: { again, added: false, allDocuments } });
      return started;
    },
    /** A request marked as a Check asked from the conversation, such as Try again there. */
    ask: async (input: NoteRequestInput): Promise<NoteRequestStart> =>
      (await askAsCheck(input)).start,
    stop(mindId: string, { keepQueued = false }: { keepQueued?: boolean } = {}): void {
      const asked = running.get(mindId);
      if (asked) {
        if (keepQueued && options.turnNow(asked.conversationId)?.turnId !== asked.turnId) return;
        asked.stopped = true;
        stopTurn(asked.conversationId, asked.turnId);
      } else if (starting.has(mindId)) stopping.add(mindId);
    },
    inProgress(mindId: string): CheckGoingOn | undefined {
      const pending = starting.get(mindId);
      return (
        running.get(mindId) ??
        (pending && {
          asked: pending.asked,
          ended: pending.started,
          isStopping: () => stopping.has(mindId),
        })
      );
    },
    running(): OwnAiCheckStarted[] {
      return [...running]
        .filter(([, asked]) => !asked.stopped)
        .map(([mindId, asked]) => toldOf(mindId, asked));
    },
  };
}
