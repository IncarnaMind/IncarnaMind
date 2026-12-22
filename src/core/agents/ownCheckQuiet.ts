import type { OwnAiProgress } from "./ownAiProgress";

/** How long a check's program may send nothing before the card says so (#4995). */
export const CHECK_QUIET_MS = 60_000;

/**
 * Tells when nothing has come from a check's program for a while, and when something comes again:
 * anything at all one of its runs sends counts. While a run waits on one of our own Tools the
 * program isn't the silent one.
 */
export function createCheckQuiet(tell: (quiet: boolean) => void, after = CHECK_QUIET_MS) {
  const waiting = new Map<number, Set<string>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quiet = false;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if ([...waiting.values()].some(({ size }) => size > 0)) return;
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
    came,
    heard(run: number, step?: OwnAiProgress) {
      const calls = waiting.get(run) ?? new Set();
      waiting.set(run, calls);
      if (step?.kind === "tool") {
        if (step.done) calls.delete(step.id ?? step.name);
        else calls.add(step.id ?? step.name);
      } else if (step?.kind !== "heard") calls.clear();
      came();
    },
    settled: (run: number) => void waiting.delete(run),
    end: () => clearTimeout(timer),
  };
}
