/** A part of a check's Passages, made with pauses for the rest of the app (#5048). */
import type { AgentCheckSentence } from "./access";
import type {
  ReadScope,
  ResolveWorkbookPassagesDeps,
  WorkbookPassageCandidate,
  WorkbookSentencePassages,
} from "./workbookRowPassages";

const IDLE_TURN_YIELD_MS = 12;
const TYPING_TURN_YIELD_MS = 4;
const TYPING_WINDOW_MS = 250;
const TYPING_PAUSE_MS = 40;

let lastInteractiveAt = 0;
let sliceBudgetStarted = 0;
let checkTail: Promise<void> = Promise.resolve();

/** Marks that the User just typed in a Note so background Check slices yield promptly for keys. */
export function noteInteractiveEdit(): void {
  lastInteractiveAt = Date.now();
}

const isUserTyping = (now: number): boolean =>
  lastInteractiveAt > 0 && now - lastInteractiveAt < TYPING_WINDOW_MS;

/** Whether the User typed in a Note within the last `TYPING_WINDOW_MS`. */
export const isUserTypingNow = (): boolean => isUserTyping(Date.now());

const pauseForTurn = (now: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, isUserTyping(now) ? TYPING_PAUSE_MS : 0));

/** Yields one cooperative turn, pausing longer while the User is actively typing. */
export const yieldCheckTurn = (): Promise<void> => pauseForTurn(Date.now());

/** Warms per-block caches cooperatively before running a `checkTask` call in a cooperative turn. */
export async function runCheckTaskTurn<T>(
  warmNote: ((mindId: string, yieldTurn: () => Promise<void>) => Promise<void>) | undefined,
  mindId: string,
  work: () => T,
): Promise<T> {
  await warmNote?.(mindId, yieldCheckTurn);
  return inCheckTurn(work);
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
  sliceBudgetStarted = Date.now();
  return sliceBudgetStarted;
}

/**
 * Serializes synchronous main-thread Check steps across parallel workers and inserts a pause
 * whenever Check work has held the event loop past the current slice budget (shorter slices and
 * a quiet pause while the User is actively typing, full speed otherwise). Only runs synchronous
 * work so async I/O (such as embeddings) never holds the turn queue. Uses `Date.now()` so
 * fake-timer unit tests never stall.
 */
export async function inCheckTurn<T>(work: () => T): Promise<T> {
  const prev = checkTail;
  let release = () => {};
  checkTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  let deferredRelease = false;
  try {
    const before = Date.now();
    const limit = isUserTyping(before) ? TYPING_TURN_YIELD_MS : IDLE_TURN_YIELD_MS;
    if (sliceBudgetStarted === 0) sliceBudgetStarted = before;
    if (before - sliceBudgetStarted >= limit) {
      await pauseForTurn(before);
      sliceBudgetStarted = Date.now();
    }
    const result = work();
    const after = Date.now();
    if (isUserTyping(after) && after - sliceBudgetStarted >= TYPING_TURN_YIELD_MS) {
      deferredRelease = true;
      void pauseForTurn(after).finally(() => {
        sliceBudgetStarted = Date.now();
        release();
      });
    }
    return result;
  } finally {
    if (!deferredRelease) release();
  }
}

const sameMembers = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((each) => b.has(each));

/**
 * Each sentence's Passages, made with pauses for the rest of the app: a recording and the User's
 * typing go on meanwhile (#5048). What the agent may read is read again inside each turn, and all
 * of it is made anew where that changed so no Passage is ever built from a stale scope.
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
    turnStarted = await yieldTurnIfLong(turnStarted);
    const sentence = sentences[at];
    if (!sentence) continue;
    const step = await inCheckTurn(
      ():
        | { restart: true; state: ReadScope<P> }
        | { restart: false; built: WorkbookSentencePassages } => {
        const now = deps.refreshScope();
        if (!sameMembers(now.inScope, state.inScope)) return { restart: true, state: now };
        const cited = now.resolveCitedAt ? now.resolveCitedAt(sentence, at) : ofCitations?.[at];
        return { restart: false, built: make(sentence, at, now, cited) };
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
