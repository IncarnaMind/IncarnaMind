/**
 * Bounded OS-watch retry and replacement-inode lifecycle helper for `fsWatchFolder` (#4407).
 * Keeps the sweep scheduler running when `openOsWatch` fails, pauses retries while the folder or a
 * subfolder is known unreadable, backs off repeating faults exponentially up to `OS_RETRY_MAX_MS`
 * (resetting after a live event or `OS_RETRY_MAX_MS` of healthy watching), and re-arms at once on
 * a clean sweep after unreadability or a replaced root inode.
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
  let lastRootId: string | null = null;
  let armedAt = 0;
  let quickFaults = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let waitingForLimit = false;
  let probeGen = 0;
  let probing = false;
  let retryMs = initialRetryMs;

  const clearRetry = () => {
    probeGen += 1;
    probing = false;
    waitingForLimit = false;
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
    if (opts.isClosed() || active || retryTimer || probing || opts.isKnownUnreadable()) return;
    const delay = retryMs;
    retryMs = Math.min(OS_RETRY_MAX_MS, retryMs * 2);
    const gen = ++probeGen;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (gen !== probeGen || opts.isClosed() || active || opts.isKnownUnreadable()) return;
      probing = true;
      void readdir(opts.root).then(
        () => {
          if (gen !== probeGen) return;
          probing = false;
          if (!opts.isClosed() && !active && !opts.isKnownUnreadable()) arm();
        },
        (error: unknown) => {
          if (gen !== probeGen) return;
          probing = false;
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
    if (watchedRootId !== null) lastRootId = watchedRootId;
    if (Date.now() - armedAt >= OS_RETRY_MAX_MS) {
      retryMs = initialRetryMs;
      quickFaults = 1;
    } else {
      quickFaults += 1;
    }
    disarm();
    const code = errorCodeOf(error);
    if (code !== "UNKNOWN" && code !== "ENOENT" && code !== "ENOTDIR") {
      opts.onUnreadable(code);
    }
    scheduleRetry();
  };

  const onDropped = (delayMs = 0) => {
    if (opts.isClosed() || !active) return;
    if (watchedRootId !== null) lastRootId = watchedRootId;
    disarm();
    opts.onEvent(null);
    if (delayMs > 0) {
      clearRetry();
      waitingForLimit = true;
      const gen = ++probeGen;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        waitingForLimit = false;
        if (gen !== probeGen || opts.isClosed() || active || opts.isKnownUnreadable()) return;
        arm(lastRootId ?? undefined, true);
      }, delayMs);
      retryTimer.unref?.();
      return;
    }
    // A sibling folder's fault ended the shared watch worker: re-arm at once with no backoff.
    queueMicrotask(() => {
      if (opts.isClosed() || active || opts.isKnownUnreadable()) return;
      arm(lastRootId ?? undefined, true);
    });
  };

  const arm = (knownRootId?: string, preserveArmedAt = false) => {
    if (opts.isClosed() || active) return;
    clearRetry();
    active = true;
    if (!preserveArmedAt || armedAt === 0) armedAt = Date.now();
    watchedRootId = knownRootId ?? null;
    if (!knownRootId) {
      void lstat(opts.root)
        .then((info) => {
          if (opts.isClosed() || !info.isDirectory()) return;
          const id = `${info.dev}:${info.ino}`;
          if (active) watchedRootId = id;
          else if (lastRootId === null) lastRootId = id;
        })
        .catch(() => undefined);
    }
    closeHandle = openOsWatch(
      opts.root,
      opts.recursive,
      (filename) => {
        if (opts.isClosed()) return;
        retryMs = initialRetryMs;
        quickFaults = 0;
        opts.onEvent(filename);
      },
      onError,
      onDropped,
    );
  };

  return {
    arm,
    disarm,
    clearRetry,
    isActive: () => active,
    onCleanSweep(rootId: string) {
      if (!active) {
        const sameRoot = lastRootId === null || lastRootId === rootId;
        if ((retryTimer || probing) && (waitingForLimit || quickFaults >= 2) && sameRoot) return;
        retryMs = initialRetryMs;
        if (!sameRoot || (!retryTimer && !probing)) quickFaults = 0;
        arm(rootId);
      } else if (watchedRootId !== null && watchedRootId !== rootId) {
        disarm();
        retryMs = initialRetryMs;
        quickFaults = 0;
        arm(rootId);
      } else {
        if (Date.now() - armedAt >= OS_RETRY_MAX_MS) {
          retryMs = initialRetryMs;
          quickFaults = 0;
        }
        watchedRootId = rootId;
      }
    },
    close() {
      clearRetry();
      disarm();
    },
  };
}
