/** Options for per-core sleep tracking and missed-wake recovery. */
export interface SleepTrackerOptions {
  /** Interval between heartbeat checks while asleep, in ms (default 5_000). */
  beatMs?: number;
  /** Consecutive on-time beats required to conclude the process is awake and wake was missed (default 12). */
  beatsToWake?: number;
  /** Called once when the tracker ends a missed sleep on its own. */
  onMissedWake?: () => void;
}

/** Per-core tracker for system suspend/resume so awake-time limits pause while asleep. */
export interface SleepTracker {
  sleeping(): boolean;
  onSleep(listener: () => void): () => void;
  onWake(listener: () => void): () => void;
  sleep(): void;
  wake(): void;
  close(): void;
}

const DEFAULT_BEAT_MS = 5_000;
const DEFAULT_BEATS_TO_WAKE = 12;

export function createSleepTracker(options: SleepTrackerOptions = {}): SleepTracker {
  const beatMs = options.beatMs ?? DEFAULT_BEAT_MS;
  const beatsToWake = options.beatsToWake ?? DEFAULT_BEATS_TO_WAKE;
  let asleep = false;
  let closed = false;
  let beatTimer: ReturnType<typeof setInterval> | null = null;
  let lastBeat = 0;
  let onTimeBeats = 0;
  const onSleepListeners = new Set<() => void>();
  const onWakeListeners = new Set<() => void>();

  const stopBeat = () => {
    if (beatTimer === null) return;
    clearInterval(beatTimer);
    beatTimer = null;
  };

  const wake = () => {
    if (!asleep) return;
    asleep = false;
    stopBeat();
    for (const listener of [...onWakeListeners]) listener();
  };

  return {
    sleeping: () => asleep,
    onSleep(listener) {
      onSleepListeners.add(listener);
      return () => {
        onSleepListeners.delete(listener);
      };
    },
    onWake(listener) {
      onWakeListeners.add(listener);
      return () => {
        onWakeListeners.delete(listener);
      };
    },
    sleep() {
      if (asleep || closed) return;
      asleep = true;
      lastBeat = performance.now();
      onTimeBeats = 0;
      beatTimer = setInterval(() => {
        if (!asleep) return;
        const now = performance.now();
        const gap = now - lastBeat;
        lastBeat = now;
        if (gap > beatMs * 2) {
          onTimeBeats = 0;
          return;
        }
        onTimeBeats += 1;
        if (onTimeBeats < beatsToWake) return;
        options.onMissedWake?.();
        wake();
      }, beatMs);
      beatTimer.unref?.();
      for (const listener of [...onSleepListeners]) listener();
    },
    wake,
    close() {
      closed = true;
      stopBeat();
      onSleepListeners.clear();
      onWakeListeners.clear();
    },
  };
}
