/**
 * Cadence state for a paused warm-session process-tree watcher (#4184):
 * polls every 30 s while idle, switching to 2 s whenever a pause finds a new
 * descendant or a slow look sees a change, until five consecutive identical looks settle.
 */
export const TREE_EVERY_MS = 2_000;
export const PAUSED_EVERY_MS = 30_000;
export const SETTLE_LOOKS = 5;

const setsEqual = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
};

const hasNewEntry = (live: ReadonlySet<string>, prev: ReadonlySet<string>): boolean => {
  for (const key of live) if (!prev.has(key)) return true;
  return false;
};

export interface PausedCadence {
  onPause(): void;
  onResume(): void;
  recordOpenBaseline(live: Set<string>): void;
  onPauseLook(live: Set<string> | null): number;
  onPausedTick(live: Set<string> | null): number | null;
}

export function createPausedCadence(): PausedCadence {
  let hasPaused = false;
  let resumedSinceFirstPause = false;
  let pausedFast = false;
  let stableCount = 0;
  let needPauseBaseline = false;
  let previousPauseLive: Set<string> | null = null;
  let lastPausedLive: Set<string> | null = null;

  const applyPauseLook = (live: Set<string> | null): number => {
    if (live === null) {
      needPauseBaseline = true;
      pausedFast = previousPauseLive !== null;
      stableCount = 0;
      return pausedFast ? TREE_EVERY_MS : PAUSED_EVERY_MS;
    }
    needPauseBaseline = false;
    const prior = previousPauseLive;
    previousPauseLive = live;
    lastPausedLive = live;
    if (prior !== null && hasNewEntry(live, prior)) {
      pausedFast = true;
      stableCount = 1;
      return TREE_EVERY_MS;
    }
    pausedFast = false;
    stableCount = 0;
    return PAUSED_EVERY_MS;
  };

  return {
    onPause(): void {
      hasPaused = true;
      pausedFast = false;
      stableCount = 0;
      needPauseBaseline = false;
    },
    onResume(): void {
      if (hasPaused) resumedSinceFirstPause = true;
      pausedFast = false;
      stableCount = 0;
      needPauseBaseline = false;
    },
    recordOpenBaseline(live: Set<string>): void {
      if (resumedSinceFirstPause && previousPauseLive === null) {
        previousPauseLive = live;
      }
    },
    onPauseLook: applyPauseLook,
    onPausedTick(live: Set<string> | null): number | null {
      if (live === null) return null;
      if (needPauseBaseline) return applyPauseLook(live);
      if (pausedFast) {
        if (lastPausedLive !== null && setsEqual(live, lastPausedLive)) {
          stableCount += 1;
          if (stableCount >= SETTLE_LOOKS) {
            pausedFast = false;
            return PAUSED_EVERY_MS;
          }
        } else {
          lastPausedLive = live;
          stableCount = 1;
        }
        return null;
      }
      if (lastPausedLive === null) {
        lastPausedLive = live;
        return null;
      }
      if (!setsEqual(live, lastPausedLive)) {
        lastPausedLive = live;
        pausedFast = true;
        stableCount = 1;
        return TREE_EVERY_MS;
      }
      return null;
    },
  };
}
