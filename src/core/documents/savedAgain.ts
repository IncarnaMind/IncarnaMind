import type { Database } from "../storage";
import type { BlockedFile, BlockedWhy } from "./blockedFiles";
import { PROCESSING_VERSION } from "./processing";

/** How long a check waits, in all, for a file saved again that can't be read yet. */
const LOOK_MS = 5_000;
/** And for the new text of one that is being read. */
const READ_MS = 15_000;
const POLL_MS = 100;
const HELD_AGAIN_MS = 500;

export interface SavedAgainDeps {
  db: Database;
  library: {
    lookAgain(documentId: string): Promise<void>;
    blocked(path: string): BlockedFile | undefined;
    changedUnread(documentIds?: readonly string[]): { id: string; why: BlockedWhy }[];
    savedAgain(): string[];
  };
  row(documentId: string): { path: string; status: string } | undefined;
  /** In a paused Linked folder, where nothing is read until the User resumes it. */
  isPaused(documentId: string): boolean;
  isClosed(): boolean;
}

/** Those a new version of which waited to be read as the app last closed. */
const leftUnread = (db: Database): string[] =>
  db
    .all<{ id: string }>(
      `SELECT id FROM documents
       WHERE deleted_at IS NULL AND status IN ('queued', 'extracting') AND processing_version = ?`,
      [BigInt(PROCESSING_VERSION)],
    )
    .map(({ id }) => id);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The Documents saved again since their text was read. A check waits a little for them, so that it
 * reads what the files hold now; one it waited for in vain is among the files it couldn't read.
 */
export function createSavedAgain(deps: SavedAgainDeps) {
  const { library } = deps;
  const reading = new Set(leftUnread(deps.db));
  /** Waited for in vain: no check waits for them again until they are read. */
  const late = new Set<string>();

  const isRead = (id: string): boolean => {
    const status = deps.row(id)?.status;
    return status !== "queued" && status !== "extracting";
  };
  const behind = (): string[] => {
    for (const id of reading) if (isRead(id)) reading.delete(id);
    const now = new Set([...library.savedAgain(), ...reading]);
    for (const id of late) if (!now.has(id)) late.delete(id);
    return [...now];
  };
  const blockedOf = (id: string): BlockedFile | undefined => {
    const row = deps.row(id);
    return row && library.blocked(row.path);
  };
  const worthWaiting = (id: string): boolean =>
    !late.has(id) && !deps.isPaused(id) && blockedOf(id)?.why !== "online-only";
  const stopped = (stop?: AbortSignal) => stop?.aborted || deps.isClosed();

  return {
    /** A new version of the Document was found, and waits to be read. */
    changed(documentId: string): void {
      reading.add(documentId);
    },

    /** Settles once the files saved again are read, or have been waited for long enough. */
    async settled(stop?: AbortSignal): Promise<void> {
      if (stopped(stop)) return;
      for (const id of behind()) {
        if (late.has(id) && blockedOf(id)?.why === "held") await library.lookAgain(id);
      }
      const from = Date.now();
      for (;;) {
        if (stopped(stop)) return;
        const waited = Date.now() - from;
        const left = behind().filter(worthWaiting);
        for (const id of left) if (waited >= (reading.has(id) ? READ_MS : LOOK_MS)) late.add(id);
        if (left.every((id) => late.has(id))) return;
        await sleep(POLL_MS);
      }
    },

    /**
     * Reads the Document's file again if it was saved since, and waits for its text. Resolves with
     * why it couldn't be: its text is then an older one.
     */
    async readAgain(documentId: string, stop?: AbortSignal): Promise<BlockedWhy | null> {
      const from = Date.now();
      const settling = () =>
        !blockedOf(documentId) && !reading.has(documentId) && behind().includes(documentId);
      while (settling() && Date.now() - from < LOOK_MS && !stopped(stop)) await sleep(POLL_MS);
      for (;;) {
        if (stopped(stop)) return null;
        await library.lookAgain(documentId);
        const now = blockedOf(documentId);
        if (!now?.changed) break;
        if (now.why !== "held" || Date.now() - from >= LOOK_MS) return now.why;
        await sleep(HELD_AGAIN_MS);
      }
      while (reading.has(documentId) && !isRead(documentId) && !stopped(stop)) {
        if (deps.isPaused(documentId)) break;
        await sleep(POLL_MS);
      }
      return null;
    },

    /** The Documents (of these, or all of them) whose text is known to be older than their file. */
    unread(documentIds?: readonly string[]): { id: string; why: BlockedWhy }[] {
      const blocked = library.changedUnread(documentIds);
      if (late.size === 0) return blocked;
      const known = new Set(blocked.map(({ id }) => id));
      const wanted = documentIds && new Set(documentIds);
      const left = behind().filter(
        (id) => late.has(id) && !known.has(id) && (!wanted || wanted.has(id)),
      );
      return [...blocked, ...left.map((id) => ({ id, why: "saving" as const }))];
    },
  };
}
