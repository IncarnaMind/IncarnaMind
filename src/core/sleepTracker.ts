/** Per-core tracker for system suspend/resume so awake-time limits pause while asleep. */
export interface SleepTracker {
  sleeping(): boolean;
  onSleep(listener: () => void): () => void;
  onWake(listener: () => void): () => void;
  sleep(): void;
  wake(): void;
}

export function createSleepTracker(): SleepTracker {
  let asleep = false;
  const onSleepListeners = new Set<() => void>();
  const onWakeListeners = new Set<() => void>();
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
      if (asleep) return;
      asleep = true;
      for (const listener of [...onSleepListeners]) listener();
    },
    wake() {
      if (!asleep) return;
      asleep = false;
      for (const listener of [...onWakeListeners]) listener();
    },
  };
}
