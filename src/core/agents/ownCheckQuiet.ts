import type { OwnAiProgress } from "./ownAiProgress";

/** How long a check's program may send nothing before the card says so (#4995). */
export const CHECK_QUIET_MS = 60_000;

/**
 * Tells when nothing has come from a check's program for a while, and when something comes again:
 * anything at all it sends counts. While it waits on one of our own Tools it isn't the silent one.
 */
export function createCheckQuiet(tell: (quiet: boolean) => void, after = CHECK_QUIET_MS) {
  const waiting = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quiet = false;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (waiting.size > 0) return;
      quiet = true;
      tell(true);
    }, after);
  };
  const came = () => {
    arm();
    if (!quiet) return;
    quiet = false;
    tell(false);
  };
  return {
    heard(step?: OwnAiProgress) {
      if (step?.kind === "tool" && !step.done) waiting.add(step.id ?? step.name);
      else if (step?.kind !== "heard") waiting.clear();
      came();
    },
    end: () => clearTimeout(timer),
  };
}
