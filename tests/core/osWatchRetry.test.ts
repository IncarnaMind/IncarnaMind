import { chmod, lstat, mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

const { inFlightFs } = vi.hoisted(() => ({
  inFlightFs: new Set<Promise<unknown>>(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const track = <T>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      () => undefined,
      () => undefined,
    );
    inFlightFs.add(settled);
    void settled.finally(() => {
      inFlightFs.delete(settled);
    });
    return promise;
  };
  return {
    ...actual,
    readdir: (...args: Parameters<typeof actual.readdir>) => track(actual.readdir(...args)),
    lstat: (...args: Parameters<typeof actual.lstat>) => track(actual.lstat(...args)),
  };
});

interface FakeWatchCall {
  readonly root: string;
  readonly armedAt: number;
  readonly onEvent: (filename: string | null) => void;
  readonly onError: (error: unknown) => void;
  closed: boolean;
}

const watchBehavior: {
  nextError: () => unknown;
  calls: FakeWatchCall[];
} = {
  nextError: () => null,
  calls: [],
};

vi.mock("../../src/core/documents/osWatch", () => ({
  openOsWatch(
    root: string,
    _recursive: boolean,
    onEvent: (filename: string | null) => void,
    onError: (error: unknown) => void,
  ): () => void {
    const call: FakeWatchCall = {
      root,
      armedAt: Date.now(),
      onEvent,
      onError,
      closed: false,
    };
    watchBehavior.calls.push(call);
    const err = watchBehavior.nextError();
    if (err !== null) {
      queueMicrotask(() => {
        if (!call.closed) onError(err);
      });
    }
    return () => {
      call.closed = true;
    };
  },
}));

import { createResilientOsWatch } from "../../src/core/documents/osWatchRetry";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = join(
    tmpdir(),
    `im-oswatch-retry-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  await mkdir(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

async function rootIdOf(dir: string): Promise<string> {
  const info = await lstat(dir);
  return `${info.dev}:${info.ino}`;
}

function errnoError(code: string): NodeJS.ErrnoException {
  const err = new Error(`watch failed (${code})`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

const nextImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

async function flushWork(): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) {
    await nextImmediate();
    if (inFlightFs.size === 0) return;
    await Promise.allSettled([...inFlightFs]);
  }
  throw new Error(`Timed out waiting for ${inFlightFs.size} fs probe(s) to settle`);
}

afterEach(async () => {
  vi.useRealTimers();
  watchBehavior.calls = [];
  watchBehavior.nextError = () => null;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    await chmod(dir, 0o755).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("createResilientOsWatch retry backoff (#4407)", () => {
  // protects=repeated OS watch errors on a readable folder (e.g. ENOSPC) follow exponential backoff capped at 60 s instead of re-arming on every clean sweep; fails_when=onCleanSweep resets backoff and re-arms on every sweep
  test("readable folder whose watch throws on every arm backs off exponentially up to 60 s across clean sweeps", async () => {
    const root = await makeTempDir("enospc");
    const rootId = await rootIdOf(root);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(0);

    watchBehavior.nextError = () => errnoError("ENOSPC");
    const watch = createResilientOsWatch({
      root,
      recursive: true,
      settleMs: 300,
      isClosed: () => false,
      isKnownUnreadable: () => false,
      onEvent: () => undefined,
      onUnreadable: () => undefined,
      onProbeGone: () => undefined,
      onProbeUnreadable: () => undefined,
    });

    try {
      watch.arm();
      await flushWork();

      // Drive 190 clean sweeps, one every second, while the watch fails on every arm.
      for (let sec = 1; sec <= 190; sec += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        await flushWork();
        watch.onCleanSweep(rootId);
        await flushWork();
      }

      const armTimes = watchBehavior.calls.map((call) => call.armedAt);
      const gaps = armTimes.slice(1).map((time, idx) => time - (armTimes[idx] ?? 0));
      // t=0 initial arm, t=1000 first clean sweep (quickFaults=1 -> 2), then backed-off timer arms
      // at +2s, +4s, +8s, +16s, +32s, +60s, +60s (never one arm per 1s clean sweep).
      expect(armTimes).toEqual([0, 1_000, 3_000, 7_000, 15_000, 31_000, 63_000, 123_000, 183_000]);
      expect(gaps).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    } finally {
      watch.close();
    }
  });

  // protects=a live OS event resets watch retry backoff, and 60 s of healthy watching without events also resets it; fails_when=backoff stays stuck at a long delay after healthy operation or clean sweeps keep bypassing backoff
  test("a live event resets backoff, and 60 s of healthy watching resets backoff too", async () => {
    // 1. Live event resets backoff.
    {
      const root = await makeTempDir("live-reset");
      const rootId = await rootIdOf(root);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      vi.setSystemTime(0);

      let shouldFail = true;
      watchBehavior.nextError = () => (shouldFail ? errnoError("ENOSPC") : null);
      const watch = createResilientOsWatch({
        root,
        recursive: true,
        settleMs: 300,
        isClosed: () => false,
        isKnownUnreadable: () => false,
        onEvent: () => undefined,
        onUnreadable: () => undefined,
        onProbeGone: () => undefined,
        onProbeUnreadable: () => undefined,
      });

      try {
        watch.arm(rootId);
        await flushWork();
        // Second quick fault via clean sweep puts us into backed-off mode (+2s, +4s, +8s).
        watch.onCleanSweep(rootId);
        await flushWork();
        // Clean sweep during backoff must NOT re-arm.
        const countBeforeBlockedSweep = watchBehavior.calls.length;
        watch.onCleanSweep(rootId);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBeforeBlockedSweep);

        await vi.advanceTimersByTimeAsync(2_000);
        await flushWork();
        await vi.advanceTimersByTimeAsync(4_000);
        await flushWork();

        // Next retry at +8s succeeds and receives a live event.
        shouldFail = false;
        await vi.advanceTimersByTimeAsync(8_000);
        await flushWork();
        expect(watch.isActive()).toBe(true);
        const healthyCall = watchBehavior.calls.at(-1);
        healthyCall?.onEvent("added.txt");

        // A later fault starts from the initial 2 s retry delay (not 16 s).
        shouldFail = true;
        const countBeforeFault = watchBehavior.calls.length;
        const faultAt = Date.now();
        healthyCall?.onError(errnoError("ENOSPC"));
        await flushWork();

        await vi.advanceTimersByTimeAsync(2_000);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBeforeFault + 1);
        expect(watchBehavior.calls.at(-1)?.armedAt).toBe(faultAt + 2_000);
      } finally {
        watch.close();
      }
      vi.useRealTimers();
      watchBehavior.calls = [];
    }

    // 2. 60 s of healthy watching without any live event resets backoff (59 s does not).
    {
      const root = await makeTempDir("healthy-60s");
      const rootId = await rootIdOf(root);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      vi.setSystemTime(0);

      let shouldFail = true;
      watchBehavior.nextError = () => (shouldFail ? errnoError("ENOSPC") : null);
      const watch = createResilientOsWatch({
        root,
        recursive: true,
        settleMs: 300,
        isClosed: () => false,
        isKnownUnreadable: () => false,
        onEvent: () => undefined,
        onUnreadable: () => undefined,
        onProbeGone: () => undefined,
        onProbeUnreadable: () => undefined,
      });

      try {
        watch.arm(rootId);
        await flushWork();
        watch.onCleanSweep(rootId);
        await flushWork();
        // Confirm clean sweep is suppressed while backed off.
        const countBeforeSuppressed = watchBehavior.calls.length;
        watch.onCleanSweep(rootId);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBeforeSuppressed);

        // Advance +2s (fails -> next +4s), +4s (fails -> next +8s).
        await vi.advanceTimersByTimeAsync(2_000);
        await flushWork();
        await vi.advanceTimersByTimeAsync(4_000);
        await flushWork();

        // Retry at +8s succeeds, stays healthy for 59 s, then faults: still backs off to +16s.
        shouldFail = false;
        await vi.advanceTimersByTimeAsync(8_000);
        await flushWork();
        const call59 = watchBehavior.calls.at(-1);
        await vi.advanceTimersByTimeAsync(59_000);
        watch.onCleanSweep(rootId);
        shouldFail = true;
        const countBefore59Fault = watchBehavior.calls.length;
        const fault59At = Date.now();
        call59?.onError(errnoError("ENOSPC"));
        await flushWork();
        await vi.advanceTimersByTimeAsync(2_000);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBefore59Fault);

        // Next retry at +16s succeeds and stays healthy for a full 60 s (no live events).
        shouldFail = false;
        await vi.advanceTimersByTimeAsync(14_000);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBefore59Fault + 1);
        expect(watchBehavior.calls.at(-1)?.armedAt).toBe(fault59At + 16_000);
        const call60 = watchBehavior.calls.at(-1);

        await vi.advanceTimersByTimeAsync(60_000);
        // Fault after 60 s healthy (even without a live event or clean sweep) resets to +2s.
        shouldFail = true;
        const countBefore60Fault = watchBehavior.calls.length;
        const fault60At = Date.now();
        call60?.onError(errnoError("ENOSPC"));
        await flushWork();

        await vi.advanceTimersByTimeAsync(2_000);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBefore60Fault + 1);
        expect(watchBehavior.calls.at(-1)?.armedAt).toBe(fault60At + 2_000);
      } finally {
        watch.close();
      }
    }
  });

  // protects=making a chmod 000 folder readable again still re-arms on the very first clean sweep with no backoff wait; fails_when=backoff suppresses recovery after chmod 755
  test.skipIf(process.platform === "win32")(
    "folder made readable again after chmod 000 still re-arms on the first clean sweep",
    async () => {
      const root = await makeTempDir("chmod-recovery");
      const rootId = await rootIdOf(root);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      vi.setSystemTime(0);

      let knownUnreadable = false;
      let shouldFail = false;
      watchBehavior.nextError = () => (shouldFail ? errnoError("EACCES") : null);
      const watch = createResilientOsWatch({
        root,
        recursive: true,
        settleMs: 300,
        isClosed: () => false,
        isKnownUnreadable: () => knownUnreadable,
        onEvent: () => undefined,
        onUnreadable: () => undefined,
        onProbeGone: () => undefined,
        onProbeUnreadable: () => {
          knownUnreadable = true;
        },
      });

      try {
        watch.arm(rootId);
        await flushWork();
        expect(watch.isActive()).toBe(true);

        // Even after repeated faults into backoff, chmod 000 pauses retries and chmod 755 re-arms at once.
        shouldFail = true;
        watchBehavior.calls.at(-1)?.onError(errnoError("EACCES"));
        await flushWork();
        watch.onCleanSweep(rootId);
        await flushWork();
        const countBeforeSuppressed = watchBehavior.calls.length;
        watch.onCleanSweep(rootId);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBeforeSuppressed);

        await chmod(root, 0o000);
        knownUnreadable = true;
        watch.clearRetry();
        await vi.advanceTimersByTimeAsync(120_000);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countBeforeSuppressed);

        await chmod(root, 0o755);
        knownUnreadable = false;
        shouldFail = false;
        watch.onCleanSweep(rootId);
        await flushWork();
        expect(watch.isActive()).toBe(true);
        expect(watchBehavior.calls.length).toBe(countBeforeSuppressed + 1);
      } finally {
        watch.close();
      }
    },
  );

  // protects=replacing a watched folder root still re-arms at once on the new inode even if the old root was backed off; fails_when=replaced root waits behind the old root's retry timer
  test.skipIf(process.platform === "win32")(
    "replaced root re-arms at once on the new folder even while the old root was backed off",
    async () => {
      const parent = await makeTempDir("replace-parent");
      const root = join(parent, "Watched");
      const moved = join(parent, "WatchedOld");
      await mkdir(root, { recursive: true });
      const oldRootId = await rootIdOf(root);

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      vi.setSystemTime(0);

      let shouldFail = true;
      watchBehavior.nextError = () => (shouldFail ? errnoError("ENOSPC") : null);
      const watch = createResilientOsWatch({
        root,
        recursive: true,
        settleMs: 300,
        isClosed: () => false,
        isKnownUnreadable: () => false,
        onEvent: () => undefined,
        onUnreadable: () => undefined,
        onProbeGone: () => undefined,
        onProbeUnreadable: () => undefined,
      });

      try {
        watch.arm();
        await flushWork();
        watch.onCleanSweep(oldRootId);
        await flushWork();

        // Confirm clean sweep on the same old root is suppressed during backoff.
        const countWhileBackedOff = watchBehavior.calls.length;
        watch.onCleanSweep(oldRootId);
        await flushWork();
        expect(watchBehavior.calls.length).toBe(countWhileBackedOff);

        // Replace the directory with a brand-new inode; first clean sweep re-arms immediately.
        await rename(root, moved);
        await mkdir(root, { recursive: true });
        const newRootId = await rootIdOf(root);
        expect(newRootId).not.toBe(oldRootId);

        shouldFail = false;
        watch.onCleanSweep(newRootId);
        await flushWork();
        expect(watch.isActive()).toBe(true);
        expect(watchBehavior.calls.length).toBe(countWhileBackedOff + 1);
      } finally {
        watch.close();
      }
    },
  );
});
