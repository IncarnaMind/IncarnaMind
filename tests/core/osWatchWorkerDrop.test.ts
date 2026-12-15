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
    crashForRoot: (_root: string): Error | null => null,
    spawnCount: 0,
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
  private ended = false;

  postMessage(request: WatchWorkerRequest): void {
    if (this.ended) return;
    if ("close" in request) {
      this.ended = true;
      this.emit("exit", 0);
      return;
    }
    if (request.kind === "remove") return;
    workerState.adds.push({ root: request.root, armedAt: Date.now() });
    const crash = workerState.crashForRoot(request.root);
    if (crash) {
      queueMicrotask(() => {
        if (this.ended) return;
        this.ended = true;
        this.emit("error", crash);
      });
      return;
    }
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

  unref(): void {
    // No-op in fake worker.
  }

  terminate(): Promise<number> {
    if (!this.ended) {
      this.ended = true;
      this.emit("exit", 0);
    }
    return Promise.resolve(0);
  }
}

vi.mock("../../src/core/documents/watchWorker?nodeWorker", () => ({
  default: () => {
    workerState.spawnCount += 1;
    return new FakeWatchWorker();
  },
}));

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

const nextImmediate = () => new Promise<void>((resolveImmediate) => setImmediate(resolveImmediate));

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
  workerState.adds = [];
  workerState.crashForRoot = () => null;
  workerState.spawnCount = 0;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

let nextBaseTime = 1_000_000;

describe.skipIf(process.platform === "win32")(
  "shared watch worker drops healthy sibling only to re-arm it at once (#4407)",
  () => {
    // protects=when a faulting folder ends the real shared watch worker repeatedly (including past MAX_RESPAWNS_IN_WINDOW), osWatch notifies the healthy sibling via onDropped so it re-arms at every fault time with no backoff while only the faulting folder backs off (#4407); fails_when=osWatch falls through to onError on every active folder and backs off healthy siblings
    test.each([
      { name: "path-attributed worker crash", attachPath: true },
      {
        name: "unattributed worker crash while healthy folder is already armed",
        attachPath: false,
      },
    ])(
      "healthy folder stays at fault times across respawn-window exhaustion ($name)",
      async ({ attachPath }) => {
        const healthyRoot = await makeTempDir("healthy");
        const faultyRoot = await makeTempDir("faulty");
        const healthyRootId = await rootIdOf(healthyRoot);
        const faultyRootId = await rootIdOf(faultyRoot);

        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const baseTime = nextBaseTime;
        nextBaseTime += 1_000_000;
        vi.setSystemTime(baseTime);

        workerState.crashForRoot = (root) => {
          if (root !== faultyRoot) return null;
          const err = new Error("watch failed (ENOSPC)") as NodeJS.ErrnoException;
          err.code = "ENOSPC";
          if (attachPath) err.path = faultyRoot;
          return err;
        };

        const healthyUnreadable: string[] = [];
        const faultyUnreadable: string[] = [];
        const healthyWatch = createResilientOsWatch({
          root: healthyRoot,
          recursive: true,
          settleMs: 300,
          isClosed: () => false,
          isKnownUnreadable: () => false,
          onEvent: () => undefined,
          onUnreadable: (code) => healthyUnreadable.push(code),
          onProbeGone: () => undefined,
          onProbeUnreadable: () => undefined,
        });
        const faultyWatch = createResilientOsWatch({
          root: faultyRoot,
          recursive: true,
          settleMs: 300,
          isClosed: () => false,
          isKnownUnreadable: () => false,
          onEvent: () => undefined,
          onUnreadable: (code) => faultyUnreadable.push(code),
          onProbeGone: () => undefined,
          onProbeUnreadable: () => undefined,
        });

        try {
          healthyWatch.arm(healthyRootId);
          await flushWork();
          faultyWatch.arm(faultyRootId);
          await flushWork();

          expect(healthyWatch.isActive()).toBe(true);
          expect(faultyWatch.isActive()).toBe(false);

          for (let sec = 1; sec <= 190; sec += 1) {
            await vi.advanceTimersByTimeAsync(1_000);
            await flushWork();
            healthyWatch.onCleanSweep(healthyRootId);
            faultyWatch.onCleanSweep(faultyRootId);
            await flushWork();
            expect(healthyWatch.isActive()).toBe(true);
          }

          const faultyArmTimes = workerState.adds
            .filter((entry) => entry.root === faultyRoot)
            .map((entry) => entry.armedAt - baseTime);
          const healthyArmTimes = workerState.adds
            .filter((entry) => entry.root === healthyRoot)
            .map((entry) => entry.armedAt - baseTime);

          expect(faultyArmTimes).toEqual([
            0, 1_000, 3_000, 7_000, 15_000, 31_000, 63_000, 123_000, 183_000,
          ]);
          // Initial arm at 0, then an immediate re-arm at every fault time including t=7_000 (4th crash in 10 s).
          expect(healthyArmTimes).toEqual([0, ...faultyArmTimes]);
          expect(healthyUnreadable).toEqual([]);
          expect(faultyUnreadable).toHaveLength(faultyArmTimes.length);
        } finally {
          healthyWatch.close();
          faultyWatch.close();
          warn.mockRestore();
        }
      },
    );
  },
);
