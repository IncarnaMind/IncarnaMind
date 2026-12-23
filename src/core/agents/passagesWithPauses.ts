/** A part of a check's Passages, made with pauses for the rest of the app (#5048). */
import type { AgentCheckSentence } from "./access";
import type {
  ReadScope,
  ResolveWorkbookPassagesDeps,
  WorkbookPassageCandidate,
  WorkbookSentencePassages,
} from "./workbookRowPassages";

const TURN_YIELD_MS = 15;

/**
 * Yields to the macrotask queue once synchronous work in the current turn passes `TURN_YIELD_MS`.
 * Uses `Date.now()` so fake-timer unit tests (where `Date.now()` stays frozen) never stall.
 */
export async function yieldTurnIfLong(turnStarted: number): Promise<number> {
  if (Date.now() - turnStarted < TURN_YIELD_MS) return turnStarted;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return Date.now();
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
  let state = deps.refreshScope();
  let ofCitations = state.resolveCited(sentences);
  let resolved: WorkbookSentencePassages[] = [];
  for (let at = 0; at < sentences.length; at += 1) {
    const turn = await yieldTurnIfLong(turnStarted);
    if (turn !== turnStarted) {
      turnStarted = turn;
      const now = deps.refreshScope();
      if (!sameMembers(now.inScope, state.inScope)) {
        ofCitations = now.resolveCited(sentences);
        resolved = [];
        at = 0;
      }
      state = now;
    }
    const sentence = sentences[at];
    if (sentence) resolved.push(make(sentence, at, state, ofCitations[at]));
  }
  return resolved;
}
