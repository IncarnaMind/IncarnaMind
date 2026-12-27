import type { LibrarySnapshot } from "../../core/api";
import { logCaught } from "./errorLog";

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 15_000;

export function librarySnapshotState(
  library: LibrarySnapshot,
  libraryFolderId: string | null,
): { library: LibrarySnapshot; libraryFolderId?: null } {
  return {
    library,
    ...(libraryFolderId !== null && !library.groups.some((group) => group.id === libraryFolderId)
      ? { libraryFolderId: null }
      : {}),
  };
}

/**
 * Keeps Library reads ordered against overlapping refreshes and local moves (#1741): callers wait
 * for any superseding read, `invalidate()` drops a stale in-flight read and reports whether one
 * was dropped, and a failed read is retried after a growing rest until a read lands.
 */
export function createLibraryRefresh(
  read: () => Promise<LibrarySnapshot>,
  apply: (library: LibrarySnapshot) => void,
) {
  let ticket = 0;
  let active: { ticket: number; done: Promise<void> } | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = FIRST_RETRY_MS;

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = (failedTicket: number) => {
    if (retryTimer !== null || failedTicket !== ticket) return;
    const wait = retryDelay;
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (failedTicket !== ticket) return;
      void refresh().catch(logCaught);
    }, wait);
  };

  const refresh = async (): Promise<void> => {
    clearRetry();
    const own = ++ticket;
    const done = (async () => {
      try {
        const library = await read();
        if (own !== ticket) return;
        retryDelay = FIRST_RETRY_MS;
        apply(library);
      } catch (error) {
        scheduleRetry(own);
        throw error;
      } finally {
        if (active?.ticket === own) active = null;
      }
    })();
    active = { ticket: own, done };
    await done;
    while (active && active.ticket > own) await active.done;
  };

  return {
    invalidate(): boolean {
      clearRetry();
      ticket += 1;
      return active !== null;
    },
    refresh,
  };
}
