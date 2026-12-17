import type { ConversationFilesAdapter } from "./conversationFilesAdapter";

/** What runs for every conversation, such as clearing all copies (#1741). */
export const EVERY_CONVERSATION = "*";

/**
 * The work on the conversation files still running, so a quit can wait for it (#1741): each piece
 * by the conversation it is for, `EVERY_CONVERSATION` for all of them.
 */
export function createFilesWork() {
  // One record per call: one promise can be the work of several conversations, such as a lane's
  // pass for each conversation it runs for (#1741).
  const running = new Set<{ started: Promise<unknown>; conversation: string }>();
  return {
    track<T>(started: Promise<T>, conversation = ""): Promise<T> {
      const record = { started, conversation };
      running.add(record);
      const settled = () => running.delete(record);
      started.then(settled, settled);
      return started;
    },
    /** Settles once nothing runs, what starts meanwhile too; null when nothing runs now. */
    settled(): Promise<void> | null {
      return settledAll([
        () =>
          running.size > 0 ? Promise.allSettled([...running].map((each) => each.started)) : null,
      ]);
    },
    /** The conversations whose work is still running. */
    unfinished(): ReadonlySet<string> {
      return new Set([...running].map((each) => each.conversation).filter((each) => each !== ""));
    },
  };
}

export type FilesWork = ReturnType<typeof createFilesWork>;

/**
 * Settles once none of `sources` has anything running, waiting again for what one started while
 * another settled; null when none has anything running now.
 */
export function settledAll(
  sources: readonly (() => Promise<unknown> | null | undefined)[],
): Promise<void> | null {
  const runningNow = () => sources.flatMap((source) => source() ?? []);
  const first = runningNow();
  if (first.length === 0) return null;
  return (async () => {
    for (let now = first; now.length > 0; now = runningNow()) await Promise.allSettled(now);
  })();
}

/**
 * The core's side of closing the conversation files (#1741): new layouts stop at once, and what is
 * still removing or writing them can be waited for, or marked for the next start.
 */
export function createFilesClosing(store: ConversationFilesAdapter | undefined) {
  const flows = createFilesWork();
  const closing = new AbortController();
  const close = () => {
    closing.abort();
    store?.close?.();
  };
  return {
    /** Removals followed from their start, before they reach the store. */
    flows,
    signal: closing.signal,
    close,
    closingFiles(): Promise<void> | null {
      close();
      return settledAll([() => flows.settled(), () => store?.settled?.()]);
    },
    async markUnfinished(): Promise<void> {
      await store?.markUnfinished?.(flows.unfinished());
    },
    /** Local mode turned on removes every conversation's files, so a quit waits for the change. */
    localMode<T>(changing: Promise<T>, enabled: unknown): Promise<T> {
      if (!store) return changing;
      return flows.track(changing, enabled === true ? EVERY_CONVERSATION : "");
    },
  };
}
