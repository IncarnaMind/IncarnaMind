import type { ProgramQuiet } from "../api";
import type { OwnAiProgress } from "./ownAiProgress";

/** How long a check's program may send nothing before the card says so (#4995). */
export const CHECK_QUIET_MS = 60_000;

/**
 * Tells when nothing has come from a check's program for a while, or one of its runs can't reach its
 * AI service, and when something comes again: anything at all one of its runs sends counts. While a
 * run waits on one of our own Tools the program isn't the silent one.
 */
export function createCheckQuiet(tell: (quiet: ProgramQuiet) => void, after = CHECK_QUIET_MS) {
  const waiting = new Map<number, Set<string>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unreached = new Set<number>();
  let quiet = false;
  let told: ProgramQuiet = false;
  const say = () => {
    const now = unreached.size > 0 ? "unreached" : quiet;
    if (now === told) return;
    told = now;
    tell(now);
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if ([...waiting.values()].some(({ size }) => size > 0)) return;
      quiet = true;
      say();
    }, after);
  };
  const came = () => {
    arm();
    quiet = false;
    say();
  };
  return {
    came,
    heard(run: number, step?: OwnAiProgress) {
      const calls = waiting.get(run) ?? new Set();
      waiting.set(run, calls);
      if (step?.kind === "unreached") {
        if (step.now) unreached.add(run);
        else unreached.delete(run);
        return came();
      }
      if (step?.kind === "tool") {
        if (step.done) calls.delete(step.id ?? step.name);
        else calls.add(step.id ?? step.name);
      } else if (step?.kind !== "heard") calls.clear();
      came();
    },
    settled(run: number) {
      waiting.delete(run);
      if (unreached.delete(run)) say();
    },
    end: () => clearTimeout(timer),
  };
}
