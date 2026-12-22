/** How soon a file's check, which changes with every result of a run, is read again. */

/** How long a burst of changes to a check document waits before it is read again. */
const READ_AGAIN_MS = 150;

/** A reading from here on is felt, and the next one waits. */
const SLOW_READING_MS = 100;

/** How many times as long as a slow reading took the window is left free after it (#4972). */
const PAUSE_TIMES = 5;

export interface ReadingPace {
  /** Whether the window's last reading was a slow one. */
  slow: boolean;
  /** No change is read before this, by `performance.now()`. */
  pausedUntil: number;
}

export const AT_ONCE: ReadingPace = { slow: false, pausedUntil: 0 };

export const paceAfter = (readingMs: number): ReadingPace =>
  readingMs < SLOW_READING_MS
    ? AT_ONCE
    : { slow: true, pausedUntil: performance.now() + readingMs * PAUSE_TIMES };

export const paused = (pace: ReadingPace): boolean => performance.now() < pace.pausedUntil;

export const untilNextReading = (pace: ReadingPace): number =>
  Math.max(READ_AGAIN_MS, pace.pausedUntil - performance.now());
