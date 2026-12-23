import { awakeClock } from "../shared/awakeClock";

export interface StallWatch {
  heard(): void;
  end(): void;
}

/**
 * Calls `stalled` once nothing was `heard` for `stallMs`, not counting what `busy` says may take
 * long without a word, nor the time the computer slept. No `stallMs`, no watch.
 */
export function stallWatch(
  stallMs: number | undefined,
  busy: () => boolean | undefined,
  stalled: () => void,
): StallWatch {
  if (stallMs === undefined) return { heard: () => {}, end: () => {} };
  const everyMs = Math.min(5_000, stallMs / 4);
  const awake = awakeClock(everyMs);
  let heardAt = awake();
  const timer = setInterval(() => {
    const now = awake();
    if (busy()) heardAt = now;
    if (now - heardAt > stallMs) stalled();
  }, everyMs);
  timer.unref?.();
  return {
    heard: () => {
      heardAt = awake();
    },
    end: () => clearInterval(timer),
  };
}
