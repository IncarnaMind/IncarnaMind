/**
 * When a Linked folder can't be reached, its watcher stops and the library tries it again every
 * `retryMs` (30 s), so a folder renamed away and straight back waited for wherever that timer was
 * (#4407). A few looks soon after it went bring it back within seconds; a folder that stays away
 * is left to the retry, so a folder that is gone for long costs nothing more.
 */
const SOON_LOOKS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

export function createSoonLooks(look: (id: string) => void) {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  return {
    /** Looks for the folder `id` at each of the times above from now. */
    start(id: string): void {
      for (const ms of SOON_LOOKS_MS) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          look(id);
        }, ms);
        timer.unref?.();
        timers.add(timer);
      }
    },
    close(): void {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
