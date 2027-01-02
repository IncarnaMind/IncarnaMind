/** A part of a check's Passages, made with pauses for the rest of the app (#5048). */
import type { AgentCheckSentence } from "./access";
import type {
  ReadScope,
  ResolveWorkbookPassagesDeps,
  WorkbookPassageCandidate,
  WorkbookSentencePassages,
} from "./workbookRowPassages";

const IDLE_TURN_YIELD_MS = 15;
const TYPING_TURN_YIELD_MS = 4;
const TYPING_WINDOW_MS = 400;
const TYPING_PAUSE_MS = 40;
/** Gap between calls that proves the event loop already ran between turns. */
const IDLE_GAP_MS = 4;
const realSetTimeout = globalThis.setTimeout;
const realSetImmediate =
  typeof globalThis.setImmediate === "function" ? globalThis.setImmediate : null;

let lastInteractiveAt = 0;
let sliceBusyMs = 0;
let lastWorkEndedAt = 0;
let checkTail: Promise<void> = Promise.resolve();
let checkQueueDepth = 0;
let turnEpoch = 0;

/** Marks that the User just typed in a Note so background Check slices yield promptly for keys. */
export function noteInteractiveEdit(): void {
  lastInteractiveAt = Date.now();
}

const isUserTyping = (now: number): boolean =>
  lastInteractiveAt > 0 && now - lastInteractiveAt < TYPING_WINDOW_MS;

/** Whether the User typed in a Note within the last `TYPING_WINDOW_MS`. */
export const isUserTypingNow = (): boolean => isUserTyping(Date.now());

/** Monotonic count of cooperative pauses and turn handoffs: bumps whenever `inCheckTurn` yields. */
export const currentTurnEpoch = (): number => turnEpoch;

/** Runs `work` in a cooperative turn, calling `onYield` only when a pause occurred and `check` holds. */
export function inCheckTurnGuarded<T>(
  check: boolean,
  onYield: () => void,
  work: () => T,
): Promise<T> {
  if (!check) return inCheckTurn(work);
  const epoch = turnEpoch;
  return inCheckTurn(() => {
    if (turnEpoch !== epoch) onYield();
    return work();
  });
}

const yieldMacrotask = (): Promise<void> =>
  realSetImmediate
    ? new Promise<void>((resolve) => realSetImmediate(resolve))
    : typeof MessageChannel === "function"
      ? new Promise<void>((resolve) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => {
            port1.close();
            port2.close();
            resolve();
          };
          port2.postMessage(undefined);
        })
      : new Promise<void>((resolve) => realSetTimeout(resolve, 0));

const pauseForTurn = async (now: number): Promise<void> => {
  if (isUserTyping(now)) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, TYPING_PAUSE_MS));
  } else {
    await yieldMacrotask();
  }
  sliceBusyMs = 0;
  turnEpoch += 1;
};

/** Wraps `checkTask` and `landJudged` so each runs in a cooperative turn without growing `access.ts`. */
export function createCheckTurns<
  TaskArgs extends unknown[],
  TaskResult,
  LandArgs extends unknown[],
  LandResult,
>(checkTask: (...args: TaskArgs) => TaskResult, landJudged: (...args: LandArgs) => LandResult) {
  return {
    task: (...args: TaskArgs): Promise<TaskResult> => inCheckTurn(() => checkTask(...args)),
    land: (before: () => void, ...args: LandArgs): Promise<LandResult> =>
      inCheckTurn(() => landJudged(...args), before),
  };
}

/**
 * Yields to the macrotask queue once synchronous work in the current turn passes the slice budget.
 * Uses `Date.now()` so fake-timer unit tests (where `Date.now()` stays frozen) never stall.
 */
export async function yieldTurnIfLong(turnStarted: number): Promise<number> {
  const now = Date.now();
  const limit = isUserTyping(now) ? TYPING_TURN_YIELD_MS : IDLE_TURN_YIELD_MS;
  if (now - turnStarted < limit) return turnStarted;
  await pauseForTurn(now);
  return Date.now();
}

/**
 * Serializes synchronous main-thread Check steps across parallel workers and inserts a pause
 * whenever continuous Check work has held the event loop past the current slice budget (shorter
 * slices and a quiet pause while the User is actively typing, macrotask yield at the idle budget
 * otherwise). Only runs synchronous work so async I/O (such as embeddings) never holds the turn
 * queue. Uses `Date.now()` so fake-timer unit tests never stall.
 */
export async function inCheckTurn<T>(work: () => T, beforeWork?: () => void): Promise<T> {
  const now = Date.now();
  if (now - lastWorkEndedAt >= IDLE_GAP_MS) sliceBusyMs = 0;
  const limit = isUserTyping(now) ? TYPING_TURN_YIELD_MS : IDLE_TURN_YIELD_MS;
  // Fast path when no other turn is waiting and the current slice budget still has room.
  if (checkQueueDepth === 0 && !isUserTyping(now) && sliceBusyMs < limit) {
    beforeWork?.();
    const start = Date.now();
    try {
      return work();
    } finally {
      const end = Date.now();
      sliceBusyMs += Math.max(0, end - start);
      lastWorkEndedAt = end;
    }
  }
  checkQueueDepth += 1;
  const prev = checkTail;
  let release = () => {};
  checkTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waited = checkQueueDepth > 1;
  if (waited) await prev;
  let deferredRelease = false;
  try {
    const before = Date.now();
    if (before - lastWorkEndedAt >= IDLE_GAP_MS) sliceBusyMs = 0;
    const beforeLimit = isUserTyping(before) ? TYPING_TURN_YIELD_MS : IDLE_TURN_YIELD_MS;
    if (sliceBusyMs >= beforeLimit) {
      await pauseForTurn(before);
      waited = false;
    } else if (waited) {
      turnEpoch += 1;
    }
    beforeWork?.();
    const start = Date.now();
    const result = work();
    const after = Date.now();
    sliceBusyMs += Math.max(0, after - start);
    lastWorkEndedAt = after;
    if (isUserTyping(after) && sliceBusyMs >= TYPING_TURN_YIELD_MS) {
      deferredRelease = true;
      void pauseForTurn(after).finally(() => {
        checkQueueDepth -= 1;
        release();
      });
    }
    return result;
  } finally {
    if (!deferredRelease) {
      checkQueueDepth -= 1;
      release();
    }
  }
}

const sameMembers = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((each) => b.has(each));

/**
 * Each sentence's Passages, made with pauses for the rest of the app: a recording and the User's
 * typing go on meanwhile (#5048). Whenever a yield or turn wait occurred since the scope was last
 * read, what the agent may read is refreshed inside the turn before building the Passage, and all
 * of it is made anew where that changed so no Passage is ever built from a stale scope.
 */
export async function assembled<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: Pick<ResolveWorkbookPassagesDeps<P>, "refreshScope">,
  started: number,
  make: (
    sentence: AgentCheckSentence,
    at: number,
    state: ReadScope<P>,
    cited: ReturnType<ReadScope<P>["resolveCited"]>[number] | undefined,
  ) => WorkbookSentencePassages,
): Promise<WorkbookSentencePassages[]> {
  let turnStarted = await yieldTurnIfLong(started);
  let stateEpoch = turnEpoch;
  let state = await inCheckTurn(() => {
    stateEpoch = turnEpoch;
    return deps.refreshScope();
  });
  let ofCitations = state.resolveCitedAt
    ? null
    : await inCheckTurn(() => state.resolveCited(sentences));
  let resolved: WorkbookSentencePassages[] = [];
  for (let at = 0; at < sentences.length; at += 1) {
    turnStarted = await yieldTurnIfLong(turnStarted);
    const sentence = sentences[at];
    if (!sentence) continue;
    const step = await inCheckTurn(
      ():
        | { restart: true; state: ReadScope<P> }
        | { restart: false; built: WorkbookSentencePassages } => {
        if (turnEpoch !== stateEpoch) {
          const now = deps.refreshScope();
          stateEpoch = turnEpoch;
          if (!sameMembers(now.inScope, state.inScope)) return { restart: true, state: now };
          state = now;
        }
        const cited = state.resolveCitedAt ? state.resolveCitedAt(sentence, at) : ofCitations?.[at];
        return { restart: false, built: make(sentence, at, state, cited) };
      },
    );
    if (step.restart) {
      state = step.state;
      ofCitations = state.resolveCitedAt
        ? null
        : await inCheckTurn(() => state.resolveCited(sentences));
      resolved = [];
      at = -1;
      continue;
    }
    resolved.push(step.built);
  }
  return resolved;
}
