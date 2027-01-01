/** A part of a check's Passages, made with pauses for the rest of the app (#5048). */
import type { AgentCheckSentence } from "./access";
import type {
  ReadScope,
  ResolveWorkbookPassagesDeps,
  WorkbookPassageCandidate,
  WorkbookSentencePassages,
} from "./workbookRowPassages";

const TURN_YIELD_MS = 8;
const PAUSE_MS = 2;

let lastCheckYield = 0;
let checkTail: Promise<void> = Promise.resolve();

const pauseMacrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

/**
 * Yields to the macrotask queue once synchronous work in the current turn passes `TURN_YIELD_MS`.
 * Uses `Date.now()` so fake-timer unit tests (where `Date.now()` stays frozen) never stall.
 */
export async function yieldTurnIfLong(turnStarted: number): Promise<number> {
  if (Date.now() - turnStarted < TURN_YIELD_MS) return turnStarted;
  await pauseMacrotask();
  lastCheckYield = Date.now();
  return lastCheckYield;
}

/**
 * Serializes synchronous main-thread Check steps across parallel workers and inserts a short
 * macrotask pause whenever Check work has held the event loop for `TURN_YIELD_MS`, so typing and
 * UI events never queue behind back-to-back worker bursts. Uses `Date.now()` so fake-timer unit
 * tests never stall.
 */
export async function inCheckTurn<T>(work: () => T | Promise<T>): Promise<T> {
  const prev = checkTail;
  let release = () => {};
  checkTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    if (lastCheckYield > 0 && Date.now() - lastCheckYield >= TURN_YIELD_MS) {
      await pauseMacrotask();
    }
    const started = Date.now();
    const result = await work();
    const ended = Date.now();
    if (ended - started >= TURN_YIELD_MS) {
      await pauseMacrotask();
      lastCheckYield = Date.now();
    } else if (lastCheckYield === 0) {
      lastCheckYield = ended;
    }
    return result;
  } finally {
    release();
  }
}

const sameMembers = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((each) => b.has(each));

/**
 * Each sentence's Passages, made with pauses for the rest of the app: a recording and the User's
 * typing go on meanwhile (#5048). What the agent may read is read again after each pause, and all
 * of it is made anew where that changed.
 */
export async function assembled<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
  started: number,
  make: (
    sentence: AgentCheckSentence,
    at: number,
    state: ReadScope<P>,
    cited: ReturnType<ReadScope<P>["resolveCited"]>[number] | undefined,
  ) => WorkbookSentencePassages,
): Promise<WorkbookSentencePassages[]> {
  let turnStarted = await yieldTurnIfLong(started);
  let state = await inCheckTurn(() => deps.refreshScope());
  let ofCitations = state.resolveCitedAt
    ? null
    : await inCheckTurn(() => state.resolveCited(sentences));
  let resolved: WorkbookSentencePassages[] = [];
  for (let at = 0; at < sentences.length; at += 1) {
    const turn = await yieldTurnIfLong(turnStarted);
    if (turn !== turnStarted) {
      turnStarted = turn;
      const now = await inCheckTurn(() => deps.refreshScope());
      if (!sameMembers(now.inScope, state.inScope)) {
        ofCitations = now.resolveCitedAt
          ? null
          : await inCheckTurn(() => now.resolveCited(sentences));
        resolved = [];
        at = 0;
      }
      state = now;
    }
    const sentence = sentences[at];
    if (sentence) {
      const built = await inCheckTurn(() => {
        const cited = state.resolveCitedAt ? state.resolveCitedAt(sentence, at) : ofCitations?.[at];
        return make(sentence, at, state, cited);
      });
      resolved.push(built);
    }
  }
  return resolved;
}
