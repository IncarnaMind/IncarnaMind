import type { LibrarySnapshot } from "../../core/api";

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
 * for any superseding read, and `invalidate()` drops a stale in-flight read and reports whether one was dropped.
 */
export function createLibraryRefresh(
  read: () => Promise<LibrarySnapshot>,
  apply: (library: LibrarySnapshot) => void,
) {
  let ticket = 0;
  let active: { ticket: number; done: Promise<void> } | null = null;

  return {
    invalidate(): boolean {
      ticket += 1;
      return active !== null;
    },

    async refresh(): Promise<void> {
      const own = ++ticket;
      const done = (async () => {
        try {
          const library = await read();
          if (own !== ticket) return;
          apply(library);
        } finally {
          if (active?.ticket === own) active = null;
        }
      })();
      active = { ticket: own, done };
      await done;
      while (active && active.ticket > own) await active.done;
    },
  };
}
