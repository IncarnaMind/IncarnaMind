import { app, session } from "electron";
import { stallWatchWorkerClose, watchWorkersClosing } from "../core/documents/osWatch";
import type { FileLogger } from "./log";
import { updateInstallsAtQuit } from "./updater";

const WATCH_CLOSE_WAIT_MS = 2_000;
const FLUSH_WAIT_MS = 500;

const delay = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

export interface WatchQuitHost {
  /** The folder-watch workers still closing, or null when none is. */
  closing(): Promise<void> | null;
  /** Writes what Chromium keeps in memory: site storage and cookies. */
  flush(): Promise<void>;
  /** False while a downloaded update waits to install at quit. */
  mayEnd(): boolean;
  /** Exits the usual way, with no second round of quit events, and the app's own `quit`. */
  exit(): void;
  /** Ends the process at once, without waiting for the worker. */
  end(): void;
}

/**
 * A quit's limit on the folder-watch worker (#4407). On macOS closing a folder watch waits on
 * `fseventsd`, which stays busy for as long as the disk is, and Electron waits for every worker
 * thread before the process exits, so the app couldn't quit until it answered; ending the worker
 * doesn't help while it is inside that call. Once the core has closed (the database closed, the
 * run marked as quitting), the quit waits a short while for the worker, then ends the process.
 * The worker holds only its watches and the names of changes not yet reported, which the next
 * start's read of each Linked folder finds again.
 */
export function createWatchQuit(
  host: WatchQuitHost,
  log: Pick<FileLogger, "warn">,
  limitMs = WATCH_CLOSE_WAIT_MS,
) {
  let held = false;
  return {
    /** For `will-quit`, after the core has closed. True when it holds the quit. */
    hold(event: { preventDefault(): void }): boolean {
      if (held) {
        event.preventDefault();
        return true;
      }
      const pending = host.closing();
      if (!pending) return false;
      held = true;
      event.preventDefault();
      const started = Date.now();
      void (async () => {
        const exited = await Promise.race([
          pending.then(() => true),
          delay(limitMs).then(() => false),
        ]);
        if (exited) {
          // In a turn of its own, as in `quitWait`: not while Electron still handles this quit.
          setTimeout(() => host.exit(), 0);
          return;
        }
        log.warn("app.watchWorkerStuck", { waitedMs: Date.now() - started });
        // An update ready meanwhile installs at the app's own `quit`, which ending it would skip.
        if (!host.mayEnd()) {
          setTimeout(() => host.exit(), 0);
          return;
        }
        await Promise.race([host.flush().catch(() => undefined), delay(FLUSH_WAIT_MS)]);
        host.end();
      })();
      return true;
    },
  };
}

if (import.meta.env.MODE === "test" && process.env.INCARNAMIND_TEST_WATCH_CLOSE_STALL)
  stallWatchWorkerClose(process.env.INCARNAMIND_TEST_WATCH_CLOSE_STALL);

let appWatchQuit: ReturnType<typeof createWatchQuit> | null = null;

/**
 * The app's `will-quit`, once the core has closed. Only on macOS: Linux closes its watches without
 * waiting, and Windows watches on the core's own thread. A quit that installs an update isn't held,
 * as macOS takes that as cancelling the install, and the updater acts at the app's own `quit`.
 */
export function holdQuitForWatchWorker(
  event: { preventDefault(): void },
  log: Pick<FileLogger, "warn">,
): void {
  if (process.platform !== "darwin" || updateInstallsAtQuit()) return;
  appWatchQuit ??= createWatchQuit(
    {
      closing: watchWorkersClosing,
      flush: async () => {
        session.defaultSession.flushStorageData();
        await session.defaultSession.cookies.flushStore();
      },
      mayEnd: () => !updateInstallsAtQuit(),
      exit: () => app.exit(0),
      end: () => process.kill(process.pid, "SIGKILL"),
    },
    log,
  );
  appWatchQuit.hold(event);
}
