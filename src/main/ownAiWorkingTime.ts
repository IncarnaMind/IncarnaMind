import { awakeClock } from "../shared/awakeClock";
import { object } from "./agentCommand";

/**
 * Claude Code's own time for a command of its Bash or PowerShell tool: two minutes unless the call
 * asks for more, ten at most (2.1.332's defaults). A run waiting on one longer is stuck.
 */
const COMMAND_MS = 2 * 60_000;
const COMMAND_MAX_MS = 10 * 60_000;

/** How long a call of Claude Code's own tool may keep the run waiting silently, by its input. */
export function waitOf(name: string, given: unknown): number {
  const input = object(given);
  if ((name !== "Bash" && name !== "PowerShell") || input.run_in_background === true) return 0;
  const asked = typeof input.timeout === "number" && input.timeout > 0 ? input.timeout : COMMAND_MS;
  return Math.min(asked, COMMAND_MAX_MS);
}

/**
 * Aborts once a request has worked for `ms`, left out the time `waiting` says it waits on the User,
 * and the time the computer slept; `reset` starts a fresh budget for the next request (#3815).
 */
export function workingTime(ms: number, waiting: () => boolean) {
  const over = new AbortController();
  let left = ms;
  const everyMs = Math.min(1_000, ms / 4);
  const clock = awakeClock(everyMs);
  let at = clock();
  const watch = setInterval(() => {
    const now = clock();
    if (!waiting()) left -= now - at;
    at = now;
    if (left > 0) return;
    clearInterval(watch);
    over.abort();
  }, everyMs);
  watch.unref?.();
  return {
    signal: over.signal,
    reset: () => {
      left = ms;
      at = clock();
    },
    end: () => clearInterval(watch),
  };
}
