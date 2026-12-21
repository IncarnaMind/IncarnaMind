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
 * Coordinates `getLibrary` refreshes against optimistic local moves (#1741):
 * - A newer refresh supersedes an older one, and the older caller waits for the newer refresh to
 *   land before resolving so callers such as `createFolder` never run ahead of a `library.changed`
 *   read.
 * - `invalidate()` advances the ticket when a local move updates the Library optimistically so an
 *   older pre-move snapshot cannot overwrite the move or discard its buffered assignments.
 */
export function createLibraryRefresh(
  read: () => Promise<LibrarySnapshot>,
  apply: (library: LibrarySnapshot) => void,
) {
  let ticket = 0;
  let active: { ticket: number; done: Promise<void> } | null = null;

  return {
    invalidate(): void {
      ticket += 1;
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
