import { awakeClock } from "../../shared/awakeClock";
import type { SleepTracker } from "../sleepTracker";

/**
 * How long a run handed to the User's AI program may go without one sign of life before it is
 * ended as one that didn't answer (#4213). Anything the program sends counts: its answer to the
 * start of the connection, a progress line, a call or a question to the User.
 *
 * Measured, the first answer comes in well under 2 s: Claude Code answered its handshake in 0.2 s,
 * 0.4 s with a server of the User's that took 20 s (#3653); Antigravity answered in 85 ms after a
 * 118 ms start, and opened its session within 7.7 s at the slowest (#4213); seven programs, faked,
 * started in 333 ms to 1,057 ms after a restart. The clock starts at the hand-off, before the app's
 * own bounded waits in the runner, of which moving the conversation's folder is the longest (30 s);
 * so 45 s holds both, with room, and ends before Claude Code's own 60 s handshake limit would.
 */
export const START_MS = 45_000;

export interface StartLimit {
  /** Starts the clock at a hand-off to the program; a later hand-off keeps the first clock. */
  begin(): void;
  /** The program has sent something: it is alive, and no limit of the start applies again. */
  alive(): void;
  end(): void;
}

/** `stopping`: the run's stop, asked for by anyone; from then on the limit never ends the run. */
export function createStartLimit(
  ms: number,
  stopping: AbortSignal,
  silent: () => void,
  sleep?: SleepTracker,
): StartLimit;
export function createStartLimit(
  ms: number,
  stopping: AbortSignal,
  sleep: SleepTracker | undefined,
  silent: () => void,
): StartLimit;
export function createStartLimit(
  ms: number,
  stopping: AbortSignal,
  third: (() => void) | SleepTracker | undefined,
  fourth?: (() => void) | SleepTracker,
): StartLimit {
  const silent = typeof third === "function" ? third : (fourth as () => void);
  const sleep = typeof third === "function" ? (fourth as SleepTracker | undefined) : third;
  let timer: ReturnType<typeof setInterval> | undefined;
  let heard = false;
  const end = () => {
    clearInterval(timer);
    timer = undefined;
    stopping.removeEventListener("abort", end);
  };
  stopping.addEventListener("abort", end, { once: true });
  return {
    begin() {
      if (heard || timer !== undefined || stopping.aborted) return;
      const everyMs = Math.min(1_000, Math.max(5, ms / 4));
      const clock = awakeClock(everyMs);
      let left = ms;
      let at = clock();
      timer = setInterval(() => {
        const now = clock();
        if (!sleep?.sleeping()) left -= now - at;
        at = now;
        if (left > 0) return;
        end();
        silent();
      }, everyMs);
      timer.unref?.();
    },
    alive() {
      heard = true;
      end();
    },
    end,
  };
}
