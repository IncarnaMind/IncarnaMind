import type { OwnAiFailure } from "../core/adapters";
import type { OwnAiProgress } from "../core/agents/ownAiProgress";

/**
 * What a message says of a program's own tries at its AI service: one that only begins, or why one
 * failed. "offline" is a lost connection the program gives as a type, "unsaid" a failure it gives
 * no type for, and null one its service answered in a way IncarnaMind has no words for.
 */
export type ServiceTry = "begins" | { failed: OwnAiFailure | "unsaid" | null };

/** The first tries are over in seconds. */
const TOLD_FROM = 3;
const HEARD_EVERY_MS = 1_000;

/** Whether a program can't reach its AI service now, told once it has tried for a while. */
export function createReach(tell: (step: OwnAiProgress) => void) {
  let failedInARow = 0;
  let why: OwnAiFailure | null = null;
  let told = false;
  const say = (now: boolean) => {
    if (told === now) return;
    told = now;
    tell({ kind: "unreached", now });
  };
  return {
    /** What it tries again for now, as far as the program says. */
    why: () => why,
    failed(reason: OwnAiFailure | "unsaid" | null) {
      failedInARow++;
      why = reason === "unsaid" ? null : reason;
      if (reason !== "offline" && reason !== "unsaid") say(false);
      else if (failedInARow >= TOLD_FROM) say(true);
    },
    answered() {
      failedInARow = 0;
      why = null;
      say(false);
    },
  };
}

/**
 * Follows a program's stream: its own tries get it nowhere, so they neither hold off the stall
 * limit nor count as hearing from it (#5179). `progressed` takes each message once.
 */
export function followTries(
  tell: ((step: OwnAiProgress) => void) | undefined,
  of: {
    tries(message: Record<string, unknown>): ServiceTry | null;
    /** Whether it comes from the AI itself, so the service was reached. */
    answers(message: Record<string, unknown>): boolean;
  },
) {
  const reach = createReach((step) => tell?.(step));
  let toldHeard = Number.NEGATIVE_INFINITY;
  return {
    ...reach,
    stuck: (): OwnAiFailure => reach.why() ?? "stalled",
    progressed(message: Record<string, unknown>): boolean {
      const tried = of.tries(message);
      if (tried !== null) {
        if (tried !== "begins") reach.failed(tried.failed);
        return false;
      }
      if (of.answers(message)) reach.answered();
      if (performance.now() - toldHeard >= HEARD_EVERY_MS) {
        toldHeard = performance.now();
        tell?.({ kind: "heard" });
      }
      return true;
    },
  };
}
