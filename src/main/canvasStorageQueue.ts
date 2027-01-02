import {
  CANVAS_STORAGE_LIMIT_CHARS,
  type CanvasStorageDelta,
  canvasStorageDeltaChars,
  mergeCanvasStorageDelta,
} from "../shared/canvases";

interface PendingEntry {
  host: string;
  delta: CanvasStorageDelta;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Gathers rate-limited `localStorage` deltas per Canvas guest so hitting the 30-a-second channel
 * limit never drops a saved value: later writes overwrite earlier ones by key and flush once the
 * window clears or the guest closes.
 */
export function createCanvasStorageQueue(
  commit: (host: string, delta: CanvasStorageDelta) => void,
) {
  const pending = new Map<number, PendingEntry>();

  const flush = (guestId: number): void => {
    const entry = pending.get(guestId);
    if (!entry) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    pending.delete(guestId);
    commit(entry.host, entry.delta);
  };

  return {
    /**
     * Merges `delta` into any queued changes for `guestId`/`host` and schedules a flush after
     * `delayMs`. Returns false when the merged batch would exceed the storage character limit.
     */
    enqueue(guestId: number, host: string, delta: CanvasStorageDelta, delayMs: number): boolean {
      const existing = pending.get(guestId);
      if (existing && existing.host !== host) flush(guestId);
      const current = pending.get(guestId);
      const merged = mergeCanvasStorageDelta(current?.delta ?? null, delta);
      if (canvasStorageDeltaChars(merged) > CANVAS_STORAGE_LIMIT_CHARS) return false;
      if (current) {
        current.delta = merged;
        return true;
      }
      const timer = setTimeout(() => flush(guestId), Math.max(10, delayMs));
      timer.unref?.();
      pending.set(guestId, { host, delta: merged, timer });
      return true;
    },

    /** Takes and clears any queued delta for `guestId`/`host` so an immediate commit preserves order. */
    take(guestId: number, host: string): CanvasStorageDelta | null {
      const entry = pending.get(guestId);
      if (!entry) return null;
      if (entry.host !== host) {
        flush(guestId);
        return null;
      }
      if (entry.timer !== null) clearTimeout(entry.timer);
      pending.delete(guestId);
      return entry.delta;
    },

    flush,

    flushAll(): void {
      for (const guestId of [...pending.keys()]) flush(guestId);
    },
  };
}
