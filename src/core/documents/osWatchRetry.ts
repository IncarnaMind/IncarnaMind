/**
 * Bounded OS-watch retry and replacement-inode lifecycle helper for `fsWatchFolder` (#4407).
 * Keeps the sweep scheduler running when `openOsWatch` fails, backs off retries exponentially up
 * to `OS_RETRY_MAX_MS`, skips retries while the folder or a subfolder is known unreadable, and
 * re-arms immediately once a clean sweep observes readability or a replaced root inode.
 */
import { lstat, readdir } from "node:fs/promises";
import { errorCodeOf, isGone } from "./files";
import { openOsWatch } from "./osWatch";

const OS_RETRY_MIN_MS = 2_000;
const OS_RETRY_MAX_MS = 60_000;

export interface ResilientOsWatchOptions {
  root: string;
  recursive: boolean;
  settleMs: number;
  isClosed(): boolean;
  isKnownUnreadable(): boolean;
  onEvent(filename: string | null): void;
  onUnreadable(code: string): void;
  onProbeGone(): void;
  onProbeUnreadable(code: string): void;
}

export function createResilientOsWatch(opts: ResilientOsWatchOptions) {
  const initialRetryMs = Math.max(250, Math.min(OS_RETRY_MIN_MS, opts.settleMs * 10));
  let closeHandle: (() => void) | undefined;
  let active = false;
  let watchedRootId: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryMs = initialRetryMs;

  const clearRetry = () => {
    if (!retryTimer) return;
    clearTimeout(retryTimer);
    retryTimer = undefined;
  };

  const disarm = () => {
    active = false;
    watchedRootId = null;
    closeHandle?.();
    closeHandle = undefined;
  };

  const scheduleRetry = () => {
    if (opts.isClosed() || active || retryTimer || opts.isKnownUnreadable()) return;
    const delay = retryMs;
    retryMs = Math.min(OS_RETRY_MAX_MS, retryMs * 2);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (opts.isClosed() || active || opts.isKnownUnreadable()) return;
      void readdir(opts.root).then(
        () => {
          if (!opts.isClosed() && !active && !opts.isKnownUnreadable()) arm();
        },
        (error: unknown) => {
          if (opts.isClosed()) return;
          if (isGone(error)) opts.onProbeGone();
          else opts.onProbeUnreadable(errorCodeOf(error));
        },
      );
    }, delay);
    retryTimer.unref?.();
  };

  const onError = (error: unknown) => {
    if (opts.isClosed()) return;
    disarm();
    const code = errorCodeOf(error);
    if (code !== "UNKNOWN" && code !== "ENOENT" && code !== "ENOTDIR") {
      opts.onUnreadable(code);
    }
    scheduleRetry();
  };

  const arm = (knownRootId?: string) => {
    if (opts.isClosed() || active) return;
    clearRetry();
    active = true;
    watchedRootId = knownRootId ?? null;
    if (!knownRootId) {
      void lstat(opts.root)
        .then((info) => {
          if (!opts.isClosed() && active && info.isDirectory()) {
            watchedRootId = `${info.dev}:${info.ino}`;
          }
        })
        .catch(() => undefined);
    }
    closeHandle = openOsWatch(
      opts.root,
      opts.recursive,
      (filename) => {
        if (opts.isClosed()) return;
        retryMs = initialRetryMs;
        opts.onEvent(filename);
      },
      onError,
    );
  };

  return {
    arm,
    disarm,
    clearRetry,
    isActive: () => active,
    onCleanSweep(rootId: string) {
      retryMs = initialRetryMs;
      if (!active) {
        arm(rootId);
      } else if (watchedRootId !== null && watchedRootId !== rootId) {
        disarm();
        arm(rootId);
      } else {
        watchedRootId = rootId;
      }
    },
    close() {
      clearRetry();
      disarm();
    },
  };
}
