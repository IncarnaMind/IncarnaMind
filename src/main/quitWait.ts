import type { FileLogger } from "./log";

const QUIT_WAIT_MS = 10_000;
const MARK_WAIT_MS = 2_000;

export interface QuitWaitCore {
  writingDecks(): Promise<void> | null;
  closingFiles(): Promise<void> | null;
  markFilesUnfinished(): Promise<void>;
  close?(): Promise<void>;
}

const delay = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

/**
 * What the core still writes when the app quits: deck edits and conversation files, waited for
 * together under one limit before the core closes (#1741). A quit with nothing being written is
 * not held. What the files leave past the limit is marked, for the next start to remove.
 */
export function createQuitWait(
  core: () => QuitWaitCore | null,
  log: Pick<FileLogger, "warn" | "exception">,
  limitMs = QUIT_WAIT_MS,
) {
  let waiting: Promise<void> | null = null;
  let over = false;
  let quitting = false;
  let coreClosed = false;
  let coreClosing = false;
  let deadline: number | null = null;
  /** Set once an update restart or a failed update's exit waits: it quits, not `will-quit`. */
  let exitOwned = false;

  const remaining = (): number => {
    const now = Date.now();
    if (deadline === null) deadline = now + limitMs;
    return Math.max(0, deadline - now);
  };

  const runClose = (open: QuitWaitCore): Promise<void> => {
    try {
      return Promise.resolve(open.close?.()).catch((error: unknown) => {
        log.exception("app.quitCloseFailed", error);
      });
    } catch (error: unknown) {
      log.exception("app.quitCloseFailed", error);
      return Promise.resolve();
    }
  };

  const closeWithinLimit = async (open: QuitWaitCore): Promise<void> => {
    const left = remaining();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      runClose(open).then(() => false),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(true), left);
      }),
    ]);
    clearTimeout(timer);
    if (timedOut) log.warn("app.quitCloseTimedOut", { limitMs });
  };

  const wait = (): Promise<void> | null => {
    if (over) return null;
    if (waiting) return waiting;
    const open = core();
    const work = open ? [open.writingDecks(), open.closingFiles()].filter((each) => each) : [];
    if (!open || work.length === 0) {
      over = true;
      return null;
    }
    const left = remaining();
    waiting = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        Promise.allSettled(work).then(() => false),
        new Promise<boolean>((done) => {
          timer = setTimeout(() => done(true), left);
        }),
      ]);
      clearTimeout(timer);
      if (timedOut) {
        log.warn("app.quitWaitTimedOut", { limitMs });
        const marked = open.markFilesUnfinished().catch((error: unknown) => {
          log.exception("app.quitFilesMarkFailed", error);
        });
        await Promise.race([marked, delay(MARK_WAIT_MS)]);
      }
      over = true;
    })();
    return waiting;
  };

  return {
    /**
     * For `will-quit`: holds the quit while something is being written and quits again once it
     * is, or the limit has passed. A second `will-quit` meanwhile is held too, the wait unchanged.
     * While an exit of its own waits, that exit ends the app instead.
     */
    hold(event: { preventDefault(): void }, quit: () => void): boolean {
      const pending = wait();
      if (!pending) return false;
      event.preventDefault();
      if (!quitting) {
        quitting = true;
        // In a turn of its own: a wait that ends at once would ask while Electron still handles the
        // `will-quit` held here, which it ignores, and the app ran on with no window (#1741).
        void pending.finally(() =>
          setTimeout(() => {
            if (!exitOwned) quit();
          }, 0),
        );
      }
      return true;
    },
    /**
     * Holds `will-quit` while `core.close()` finishes waiting for short teardown work (#1741),
     * sharing `limitMs` with `hold`, unless `skipHold` is set (update install, whose quit macOS
     * treats as cancelled if held).
     */
    holdClose(event: { preventDefault(): void }, quit: () => void, skipHold = false): boolean {
      const open = core();
      if (!open?.close || coreClosed) return false;
      if (skipHold) {
        coreClosed = true;
        void runClose(open);
        return false;
      }
      event.preventDefault();
      if (!coreClosing) {
        coreClosing = true;
        void closeWithinLimit(open).then(() => {
          coreClosed = true;
          setTimeout(() => {
            if (!exitOwned) quit();
          }, 0);
        });
      }
      return true;
    },
    /** A failed update's own exit closes the core under the same limit as a quit. */
    async closeBeforeOwnExit(): Promise<void> {
      const open = core();
      if (!open?.close || coreClosed || coreClosing) return;
      coreClosing = true;
      await closeWithinLimit(open);
      coreClosed = true;
    },
    /**
     * Before an exit the caller makes itself: installing an update, whose quit `will-quit` mustn't
     * hold (macOS takes that as cancelling the install), or leaving after a failed one.
     */
    async beforeOwnExit(): Promise<void> {
      exitOwned = true;
      await wait();
    },
  };
}
