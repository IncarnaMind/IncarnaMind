/**
 * Cadence state for a paused warm-session process-tree watcher (#4184):
 * polls every 30 s while idle within the open baseline (or with no descendants),
 * and every 2 s for as long as any descendant outside that open baseline lives.
 */
export const TREE_EVERY_MS = 2_000;
export const PAUSED_EVERY_MS = 30_000;

const hasOutsideBaseline = (live: ReadonlySet<string>, baseline: ReadonlySet<string>): boolean => {
  for (const key of live) if (!baseline.has(key)) return true;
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
  let openBaseline: Set<string> | null = null;

  const decide = (live: Set<string>): number => {
    if (openBaseline === null) {
      openBaseline = live;
      return PAUSED_EVERY_MS;
    }
    return hasOutsideBaseline(live, openBaseline) ? TREE_EVERY_MS : PAUSED_EVERY_MS;
  };

  return {
    onPause(): void {
      hasPaused = true;
    },
    onResume(): void {
      if (hasPaused) resumedSinceFirstPause = true;
    },
    recordOpenBaseline(live: Set<string>): void {
      if (resumedSinceFirstPause && openBaseline === null) {
        openBaseline = live;
      }
    },
    onPauseLook(live: Set<string> | null): number {
      if (live === null) return openBaseline === null ? PAUSED_EVERY_MS : TREE_EVERY_MS;
      return decide(live);
    },
    onPausedTick(live: Set<string> | null): number | null {
      if (live === null) return null;
      return decide(live);
    },
  };
}
