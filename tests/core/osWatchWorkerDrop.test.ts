import { EventEmitter } from "node:events";
import { lstat, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WatchWorkerMessage, WatchWorkerRequest } from "../../src/core/documents/watchWorker";

const { inFlightFs, workerState } = vi.hoisted(() => ({
  inFlightFs: new Set<Promise<unknown>>(),
  workerState: {
    adds: [] as { root: string; armedAt: number }[],
    spawns: [] as number[],
    liveWorker: null as FakeWatchWorker | null,
    autoArm: true,
    crashForRoot: (_root: string): Error | null => null,
  },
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

class FakeWatchWorker extends EventEmitter {
  ended = false;
  readonly added = new Map<number, string>();

  postMessage(request: WatchWorkerRequest): void {
    if (this.ended) return;
    if ("close" in request) {
      this.ended = true;
      if (workerState.liveWorker === this) workerState.liveWorker = null;
      this.emit("exit", 0);
      return;
    }
    if (request.kind === "remove") {
      this.added.delete(request.id);
      return;
    }
    this.added.set(request.id, request.root);
    workerState.adds.push({ root: request.root, armedAt: Date.now() });
    const crash = workerState.crashForRoot(request.root);
    if (crash) {
      queueMicrotask(() => {
        if (this.ended) return;
        this.crash(crash);
      });
      return;
    }
    if (!workerState.autoArm) return;
    const armed: WatchWorkerMessage = {
      kind: "armed",
      id: request.id,
      roots: [resolve(request.root)],
    };
    queueMicrotask(() => {
      if (this.ended) return;
      this.emit("message", armed);
    });
  }

  emitArmed(id: number, root: string): void {
    if (this.ended) return;
    const armed: WatchWorkerMessage = {
      kind: "armed",
      id,
      roots: [resolve(root)],
    };
    this.emit("message", armed);
  }

  crash(error: Error): void {
    if (this.ended) return;
    this.ended = true;
    if (workerState.liveWorker === this) workerState.liveWorker = null;
    this.emit("error", error);
  }

  unref(): void {
    // No-op in fake worker.
  }

  terminate(): Promise<number> {
    if (!this.ended) {
      this.ended = true;
      if (workerState.liveWorker === this) workerState.liveWorker = null;
      this.emit("exit", 0);
    }
    return Promise.resolve(0);
  }
}

vi.mock("../../src/core/documents/watchWorker?nodeWorker", () => ({
  default: () => {
    workerState.spawns.push(Date.now());
    const worker = new FakeWatchWorker();
    workerState.liveWorker = worker;
    return worker;
  },
}));

import { openOsWatch } from "../../src/core/documents/osWatch";
import { createResilientOsWatch } from "../../src/core/documents/osWatchRetry";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = join(
    tmpdir(),
    `im-oswatch-worker-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  await mkdir(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

async function rootIdOf(dir: string): Promise<string> {
  const info = await lstat(dir);
  return `${info.dev}:${info.ino}`;
}

function watchError(code: string, path?: string): NodeJS.ErrnoException {
  const err = new Error(`watch failed (${code})`) as NodeJS.ErrnoException;
  err.code = code;
  if (path !== undefined) err.path = path;
  return err;
}

const nextImmediate = () => new Promise<void>((resolveImmediate) => setImmediate(resolveImmediate));

async function flushWork(): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) {
    await nextImmediate();
    if (inFlightFs.size === 0) return;
    await Promise.allSettled([...inFlightFs]);
  }
  throw new Error(`Timed out waiting for ${inFlightFs.size} fs probe(s) to settle`);
}

function makeWatch(root: string, unreadable: string[]) {
  return createResilientOsWatch({
    root,
    recursive: true,
    settleMs: 300,
    isClosed: () => false,
    isKnownUnreadable: () => false,
    onEvent: () => undefined,
    onUnreadable: (code) => unreadable.push(code),
    onProbeGone: () => undefined,
    onProbeUnreadable: () => undefined,
  });
}

function maxSpawnsInWindow(spawns: readonly number[], windowMs: number): number {
  let max = 0;
  let left = 0;
  for (let right = 0; right < spawns.length; right += 1) {
    const rightAt = spawns[right] ?? 0;
    while ((spawns[left] ?? 0) < rightAt - windowMs) left += 1;
    max = Math.max(max, right - left + 1);
  }
  return max;
}

afterEach(async () => {
  vi.useRealTimers();
  workerState.adds = [];
  workerState.spawns = [];
  workerState.liveWorker = null;
  workerState.autoArm = true;
  workerState.crashForRoot = () => null;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

let nextBaseTime = 1_000_000;

function startFakeClock(): number {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const baseTime = nextBaseTime;
  nextBaseTime += 10_000_000;
  vi.setSystemTime(baseTime);
  return baseTime;
}

describe.skipIf(process.platform === "win32")(
  "shared watch worker blame and respawn limit (#4407)",
  () => {
    // protects=real-shape watch worker end after every folder reported watching: only a path inside a root blames that folder and re-arms healthy folders at once; no path or a path outside every root blames nobody so every folder backs off together (#4407); fails_when=unattributed end re-arms one folder or path-attributed end backs off healthy siblings
    test("after all folders report watching, only a path inside one root blames that folder; no path or an outside path backs off all together", async () => {
      const healthyRoot = await makeTempDir("all-armed-healthy");
      const faultyRoot = await makeTempDir("all-armed-faulty");
      const outsideRoot = await makeTempDir("all-armed-outside");
      const healthyId = await rootIdOf(healthyRoot);
      const faultyId = await rootIdOf(faultyRoot);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      // 1. Named path inside faultyRoot after all folders reported armed: only faulty backs off.
      {
        const base = startFakeClock();
        const healthyErrors: string[] = [];
        const faultyErrors: string[] = [];
        const healthy = makeWatch(healthyRoot, healthyErrors);
        const faulty = makeWatch(faultyRoot, faultyErrors);
        try {
          healthy.arm(healthyId);
          faulty.arm(faultyId);
          await flushWork();
          const worker = workerState.liveWorker;
          expect(worker?.added.size).toBe(2);

          worker?.crash(watchError("ENOSPC", join(faultyRoot, "sub")));
          await flushWork();

          expect(healthy.isActive()).toBe(true);
          expect(faulty.isActive()).toBe(false);
          expect(healthyErrors).toEqual([]);
          expect(faultyErrors).toEqual(["ENOSPC"]);
          expect(
            workerState.adds
              .filter((entry) => entry.root === healthyRoot)
              .map((entry) => entry.armedAt - base),
          ).toEqual([0, 0]);
        } finally {
          healthy.close();
          faulty.close();
        }
        workerState.adds = [];
        workerState.spawns = [];
      }

      // 2. No path after all folders reported armed: nobody blamed, both back off together (0 healthy re-arms).
      for (const err of [watchError("ENOSPC"), watchError("ENOSPC", join(outsideRoot, "x"))]) {
        const base = startFakeClock();
        const healthyErrors: string[] = [];
        const faultyErrors: string[] = [];
        const healthy = makeWatch(healthyRoot, healthyErrors);
        const faulty = makeWatch(faultyRoot, faultyErrors);
        try {
          healthy.arm(healthyId);
          faulty.arm(faultyId);
          await flushWork();

          workerState.liveWorker?.crash(err);
          await flushWork();

          expect(healthy.isActive()).toBe(false);
          expect(faulty.isActive()).toBe(false);
          expect(healthyErrors).toEqual(["ENOSPC"]);
          expect(faultyErrors).toEqual(["ENOSPC"]);
          expect(
            workerState.adds
              .filter((entry) => entry.root === healthyRoot)
              .map((entry) => entry.armedAt - base),
          ).toEqual([0]);
          expect(workerState.spawns.map((at) => at - base)).toEqual([0]);
        } finally {
          healthy.close();
          faulty.close();
        }
        workerState.adds = [];
        workerState.spawns = [];
      }
      warn.mockRestore();
    });

    // protects=dropping the !sub.armed guess prevents wrongly blaming a newly added healthy folder when the worker ends without a path (#4407); fails_when=an un-armed healthy folder is blamed and backs off while an already-armed faulty folder respawns at once
    test("worker end without a path never blames a newly added folder that has not reported watching yet", async () => {
      const existingRoot = await makeTempDir("already-armed");
      const newHealthyRoot = await makeTempDir("just-added");
      const existingId = await rootIdOf(existingRoot);
      const newHealthyId = await rootIdOf(newHealthyRoot);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const base = startFakeClock();
      workerState.autoArm = false;

      const existingErrors: string[] = [];
      const newHealthyErrors: string[] = [];
      const existing = makeWatch(existingRoot, existingErrors);
      const newHealthy = makeWatch(newHealthyRoot, newHealthyErrors);

      try {
        existing.arm(existingId);
        await flushWork();
        const worker = workerState.liveWorker;
        const firstId = [...(worker?.added.keys() ?? [])][0];
        expect(firstId).toBeDefined();
        if (firstId !== undefined) worker?.emitArmed(firstId, existingRoot);

        // New healthy folder is added and has NOT reported armed yet when the worker crashes without a path.
        newHealthy.arm(newHealthyId);
        await flushWork();
        worker?.crash(watchError("EIO"));
        await flushWork();

        expect(existing.isActive()).toBe(false);
        expect(newHealthy.isActive()).toBe(false);
        expect(existingErrors).toEqual(["EIO"]);
        expect(newHealthyErrors).toEqual(["EIO"]);
        expect(workerState.spawns.map((at) => at - base)).toEqual([0]);
      } finally {
        existing.close();
        newHealthy.close();
        warn.mockRestore();
      }
    });

    // protects=worker ending before any folder reports watching still blames a folder whose root matches error.path and backs off all when no path is given (#4407); fails_when=path matching requires prior armed message or unattributed pre-arm crash re-arms immediately
    test("worker end before any folder reports watching blames only a matching root path and backs off all without a path", async () => {
      const healthyRoot = await makeTempDir("pre-arm-healthy");
      const faultyRoot = await makeTempDir("pre-arm-faulty");
      const healthyId = await rootIdOf(healthyRoot);
      const faultyId = await rootIdOf(faultyRoot);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      workerState.autoArm = false;

      // With a path in faultyRoot before either reports armed: faulty backs off, healthy re-arms at once.
      {
        const base = startFakeClock();
        const healthyErrors: string[] = [];
        const faultyErrors: string[] = [];
        const healthy = makeWatch(healthyRoot, healthyErrors);
        const faulty = makeWatch(faultyRoot, faultyErrors);
        try {
          healthy.arm(healthyId);
          faulty.arm(faultyId);
          workerState.liveWorker?.crash(watchError("EACCES", faultyRoot));
          await flushWork();

          expect(healthy.isActive()).toBe(true);
          expect(faulty.isActive()).toBe(false);
          expect(healthyErrors).toEqual([]);
          expect(faultyErrors).toEqual(["EACCES"]);
          expect(workerState.spawns.map((at) => at - base)).toEqual([0, 0]);
        } finally {
          healthy.close();
          faulty.close();
        }
        workerState.adds = [];
        workerState.spawns = [];
      }

      // Without a path before either reports armed: both back off together.
      {
        const base = startFakeClock();
        const healthyErrors: string[] = [];
        const faultyErrors: string[] = [];
        const healthy = makeWatch(healthyRoot, healthyErrors);
        const faulty = makeWatch(faultyRoot, faultyErrors);
        try {
          healthy.arm(healthyId);
          faulty.arm(faultyId);
          workerState.liveWorker?.crash(watchError("EACCES"));
          await flushWork();

          expect(healthy.isActive()).toBe(false);
          expect(faulty.isActive()).toBe(false);
          expect(healthyErrors).toEqual(["EACCES"]);
          expect(faultyErrors).toEqual(["EACCES"]);
          expect(workerState.spawns.map((at) => at - base)).toEqual([0]);
        } finally {
          healthy.close();
          faulty.close();
        }
      }
      warn.mockRestore();
    });

    // protects=removing a folder while it is backing off cancels its retry cleanly without starting further watches or leaving workers running (#4407); fails_when=closed folder re-arms after its backoff timer fires
    test("removing a folder while backing off cancels its retries cleanly", async () => {
      const healthyRoot = await makeTempDir("remove-healthy");
      const faultyRoot = await makeTempDir("remove-faulty");
      const healthyId = await rootIdOf(healthyRoot);
      const faultyId = await rootIdOf(faultyRoot);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      startFakeClock();

      const healthyErrors: string[] = [];
      const faultyErrors: string[] = [];
      const healthy = makeWatch(healthyRoot, healthyErrors);
      const faulty = makeWatch(faultyRoot, faultyErrors);

      try {
        healthy.arm(healthyId);
        faulty.arm(faultyId);
        await flushWork();

        workerState.liveWorker?.crash(watchError("ENOSPC", faultyRoot));
        await flushWork();
        expect(healthy.isActive()).toBe(true);
        expect(faulty.isActive()).toBe(false);

        const faultyAddsBeforeClose = workerState.adds.filter((e) => e.root === faultyRoot).length;
        faulty.close();
        await vi.advanceTimersByTimeAsync(120_000);
        await flushWork();

        expect(workerState.adds.filter((e) => e.root === faultyRoot)).toHaveLength(
          faultyAddsBeforeClose,
        );
        expect(healthy.isActive()).toBe(true);
      } finally {
        healthy.close();
        faulty.close();
        warn.mockRestore();
      }
      expect(workerState.liveWorker).toBeNull();
    });

    test.each([true, false])(
      "100 worker ends respect the limit (named path: %s)",
      async (named) => {
        const healthyRoot = await makeTempDir("limit-healthy");
        const faultyRoot = await makeTempDir("limit-faulty");
        const healthyId = await rootIdOf(healthyRoot);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        startFakeClock();

        const healthyErrors: string[] = [];
        const healthy = makeWatch(healthyRoot, healthyErrors);
        const faultHandles: (() => void)[] = [];

        try {
          healthy.arm(healthyId);
          await flushWork();
          expect(healthy.isActive()).toBe(true);

          let forcedEnds = 0;
          let sawLimitWait = false;
          while (forcedEnds < 100) {
            if (workerState.liveWorker && !workerState.liveWorker.ended) {
              // Attach a faulty watch to the live worker, then end the worker naming its root.
              const closeFaulty = openOsWatch(
                faultyRoot,
                true,
                () => undefined,
                () => undefined,
              );
              faultHandles.push(closeFaulty);
              await flushWork();
              workerState.liveWorker?.crash(watchError("ENOSPC", named ? faultyRoot : undefined));
              forcedEnds += 1;
              await flushWork();
              if (!healthy.isActive()) sawLimitWait = true;
              continue;
            }
            // Advance fake time while waiting for the 10 s respawn limit; clean sweeps must not bypass it.
            await vi.advanceTimersByTimeAsync(1_000);
            await flushWork();
            healthy.onCleanSweep(healthyId);
            await flushWork();
          }

          // Advance past the final cooldown so healthy finishes re-arming cleanly.
          for (let step = 0; step < 62 && !healthy.isActive(); step += 1) {
            await vi.advanceTimersByTimeAsync(1_000);
            await flushWork();
            healthy.onCleanSweep(healthyId);
            await flushWork();
          }

          expect(forcedEnds).toBe(100);
          expect(sawLimitWait).toBe(true);
          expect(healthy.isActive()).toBe(true);
          if (named) expect(healthyErrors).toEqual([]);
          expect(maxSpawnsInWindow(workerState.spawns, 10_000)).toBeLessThanOrEqual(3);
        } finally {
          for (const close of faultHandles) close();
          healthy.close();
          warn.mockRestore();
        }
      },
    );

    test("a newly armed folder stays inactive through clean sweeps until the restart limit ends", async () => {
      const root = await makeTempDir("waiting-new");
      const newRoot = await makeTempDir("waiting-added");
      const newId = await rootIdOf(newRoot);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      startFakeClock();
      const closes: (() => void)[] = [];
      const added = makeWatch(newRoot, []);
      try {
        for (let i = 0; i < 3; i += 1) {
          closes.push(
            openOsWatch(
              root,
              true,
              () => undefined,
              () => undefined,
            ),
          );
          workerState.liveWorker?.crash(watchError("EIO"));
        }
        added.arm(newId);
        expect(added.isActive()).toBe(false);
        added.onCleanSweep(newId);
        expect(added.isActive()).toBe(false);
        expect(workerState.liveWorker).toBeNull();
        await vi.advanceTimersByTimeAsync(10_001);
        expect(added.isActive()).toBe(true);
        expect(workerState.adds.some((entry) => entry.root === newRoot)).toBe(true);
      } finally {
        added.close();
        for (const close of closes) close();
        warn.mockRestore();
      }
    });

    test("a clean sweep cannot restart a healthy sibling during the restart limit", async () => {
      const healthyRoot = await makeTempDir("waiting-healthy");
      const faultyRoot = await makeTempDir("waiting-faulty");
      const healthyId = await rootIdOf(healthyRoot);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      startFakeClock();
      const healthy = makeWatch(healthyRoot, []);
      const closes: (() => void)[] = [];
      try {
        healthy.arm(healthyId);
        for (let i = 0; i < 3; i += 1) {
          closes.push(
            openOsWatch(
              faultyRoot,
              true,
              () => undefined,
              () => undefined,
            ),
          );
          workerState.liveWorker?.crash(watchError("EIO", faultyRoot));
        }
        expect(healthy.isActive()).toBe(false);
        healthy.onCleanSweep(healthyId);
        expect(healthy.isActive()).toBe(false);
        expect(workerState.liveWorker).toBeNull();
        await vi.advanceTimersByTimeAsync(10_001);
        expect(healthy.isActive()).toBe(true);
      } finally {
        healthy.close();
        for (const close of closes) close();
        warn.mockRestore();
      }
    });
  },
);
