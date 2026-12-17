/**
 * Tests `createElectronAnalysisRuntime` directly against fake Electron IPC/windows (#4213):
 * - Window ready at 1 s, job taken at 60 s, finishes at 61 s: 45 s wait answers "still starting"
 *   without closing the window; follow-up call rejoins the same in-flight job and finishes at 61 s.
 * - Spare worker starting slowly after a first fast job: 45 s wait answers "still starting",
 *   window stays open, follow-up call succeeds once the spare worker takes the job at 60 s.
 * - Slow extra package load (70 s before `started`): `runAnalysisUntilStarted` waits through
 *   "still starting" and succeeds cleanly with 1 window and 1 `run` IPC.
 * - Real failure (renderer crash / worker error): fails immediately and stops retrying.
 * - Wedged start or wedged job-take (> ANALYSIS_STUCK_START_MS = 5 min): cleans up the window
 *   and allows a fresh start afterwards.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../../src/core";
import {
  ANALYSIS_STORAGE_CLEAN_LIMIT_MS,
  acquireSandboxWithinBudgets,
  createWaitBudgets,
  earlyPendingResult,
  waitForSandboxCleaning,
} from "../../src/main/analysisJobOutcome";
import {
  ANALYSIS_START_WAIT_MS,
  ANALYSIS_STUCK_START_MS,
  runAnalysisUntilStarted,
} from "../../src/main/analysisStart";
import { ANALYSIS_CHANNELS, type AnalysisRequest } from "../../src/shared/analysisWindow";

interface SimpleEmitter {
  on(event: string, listener: (...args: unknown[]) => void): void;
  once(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
  emit(event: string, ...args: unknown[]): void;
  clear(): void;
}

interface FakeWebContents {
  id: number;
  destroyed: boolean;
  sent: Array<{ channel: string; payload: unknown }>;
  emitter: SimpleEmitter;
  setAudioMuted: ReturnType<typeof vi.fn>;
  setWindowOpenHandler: ReturnType<typeof vi.fn>;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  once: (event: string, listener: (...args: unknown[]) => void) => void;
  loadURL: ReturnType<typeof vi.fn>;
  isDestroyed: () => boolean;
  close: () => void;
  getOSProcessId: () => number;
  send: (channel: string, payload: unknown) => void;
}

interface FakeWindow {
  id: number;
  destroyed: boolean;
  contents: FakeWebContents;
  webContents: FakeWebContents;
  isDestroyed: () => boolean;
  destroy: () => void;
}

const mockElectron = vi.hoisted(() => {
  const createEmitter = (): SimpleEmitter => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const on = (event: string, listener: (...args: unknown[]) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
    };
    const off = (event: string, listener: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(listener);
    };
    return {
      on,
      once(event, listener) {
        const wrapped = (...args: unknown[]) => {
          off(event, wrapped);
          listener(...args);
        };
        on(event, wrapped);
      },
      off,
      emit(event, ...args) {
        for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
      },
      clear() {
        listeners.clear();
      },
    };
  };

  const ipcEmitter = createEmitter();
  const windows: FakeWindow[] = [];
  let nextWinId = 1;
  let lastViewContents: FakeWebContents | null = null;
  let appMetrics: Array<{ pid: number; memory: { workingSetSize: number } }> = [];
  const clearStorageData = vi.fn(async (): Promise<void> => undefined);

  class MockBrowserWindow {
    id = nextWinId++;
    destroyed = false;
    contents: FakeWebContents;
    webContents: FakeWebContents;
    constructor() {
      const id = this.id;
      const emitter = createEmitter();
      const contents: FakeWebContents = {
        id,
        destroyed: false,
        sent: [],
        emitter,
        setAudioMuted: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        on: (event, listener) => {
          emitter.on(event, listener);
        },
        once: (event, listener) => {
          emitter.once(event, listener);
        },
        loadURL: vi.fn(async () => undefined),
        isDestroyed: () => contents.destroyed,
        close: () => {
          contents.destroyed = true;
        },
        getOSProcessId: () => 10_000 + id,
        send: (channel, payload) => {
          contents.sent.push({ channel, payload });
        },
      };
      this.contents = contents;
      this.webContents = contents;
      lastViewContents = contents;
      windows.push(this as unknown as FakeWindow);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
      this.webContents.destroyed = true;
    };
  }

  return {
    ipcEmitter,
    windows,
    clearStorageData,
    setAppMetrics(next: Array<{ pid: number; memory: { workingSetSize: number } }>) {
      appMetrics = next;
    },
    getLastContents: () => lastViewContents,
    reset() {
      ipcEmitter.clear();
      windows.length = 0;
      nextWinId = 1;
      lastViewContents = null;
      appMetrics = [];
      clearStorageData.mockReset();
      clearStorageData.mockResolvedValue(undefined);
    },
    emitReady(contents: FakeWebContents, state: unknown) {
      ipcEmitter.emit(ANALYSIS_CHANNELS.ready, { sender: contents }, state);
    },
    emitStarted(contents: FakeWebContents, id: number) {
      ipcEmitter.emit(ANALYSIS_CHANNELS.started, { sender: contents }, id);
    },
    emitDone(contents: FakeWebContents, reply: unknown) {
      ipcEmitter.emit(ANALYSIS_CHANNELS.done, { sender: contents }, reply);
    },
    module: {
      app: {
        isPackaged: false,
        getVersion: () => "0.1.0-test",
        commandLine: { hasSwitch: () => false },
        getAppMetrics: () => appMetrics,
      },
      BrowserWindow: MockBrowserWindow,
      ipcMain: {
        on: (channel: string, listener: (...args: unknown[]) => void) => {
          ipcEmitter.on(channel, listener);
        },
        off: (channel: string, listener: (...args: unknown[]) => void) => {
          ipcEmitter.off(channel, listener);
        },
      },
      net: { fetch: vi.fn() },
      session: {
        fromPartition: () => ({
          protocol: { handle: vi.fn() },
          webRequest: { onBeforeRequest: vi.fn() },
          setPermissionRequestHandler: vi.fn(),
          setPermissionCheckHandler: vi.fn(),
          on: vi.fn(),
          clearStorageData,
        }),
      },
    },
  };
});

vi.mock("electron", () => mockElectron.module);

import { createElectronAnalysisRuntime } from "../../src/main/analysis";

const DONE_JSON = JSON.stringify({
  end: { kind: "done" },
  output: { values: [{ name: "total", value: 42 }], printed: "" },
});

function createFakeFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "incarnamind-analysis-rt-"));
  writeFileSync(
    join(dir, "packages.json"),
    JSON.stringify({ pyodide: "0.27.0", python: "3.13.0", packages: [] }),
  );
  return dir;
}

function makeLogger() {
  const entries: Array<{ level: string; event: string; fields?: Record<string, unknown> }> = [];
  const log: Logger = {
    info(event, fields) {
      entries.push({ level: "info", event, fields });
    },
    warn(event, fields) {
      entries.push({ level: "warn", event, fields });
    },
    error(event, fields) {
      entries.push({ level: "error", event, fields });
    },
  };
  return { log, entries };
}

function windowContents(index: number): { win: FakeWindow; contents: FakeWebContents } {
  const win = mockElectron.windows[index];
  if (!win?.contents) throw new Error(`Expected mock window ${index} with webContents.`);
  return { win, contents: win.contents };
}

describe("createElectronAnalysisRuntime bounded wait on slow job start (#4213)", () => {
  let folder = "";

  beforeEach(() => {
    vi.useFakeTimers();
    mockElectron.reset();
    folder = createFakeFolder();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  // protects=a 45 s wait bound bounds how long one call waits for Python to take the job without closing the window or failing a live start (ready at 1 s, job taken at 60 s, finishes at 61 s) (#4213); fails_when=call 1 fails as "start" or destroys the window at 45 s instead of answering "still starting" and letting call 2 finish at 61 s
  it("keeps the window open at 45 s when window is ready at 1 s and job is taken at 60 s, and finishes on rejoin at 61 s", async () => {
    const { log, entries } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const job = { language: "python" as const, code: 'result("total", 42)', inputs: [] };
    const phases1: string[] = [];
    const phases2: string[] = [];

    const call1 = runtime.run(job, new AbortController().signal, (p) => phases1.push(p));

    // Window becomes ready at 1 s, receives run IPC once.
    await vi.advanceTimersByTimeAsync(1_000);
    const { win, contents } = windowContents(0);
    mockElectron.emitReady(contents, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(contents.sent).toHaveLength(1);
    const req = contents.sent[0]?.payload as AnalysisRequest;

    // At 45 s total from call1 start (44 s after ready), call1 answers "still starting" without closing the window.
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 1_000);
    const res1 = await call1;
    expect(res1.end).toEqual({
      kind: "unavailable",
      reason: "starting",
      detail: "Python is still starting.",
    });
    expect(phases1).toEqual(["starting"]);
    expect(win.destroyed).toBe(false);
    expect(mockElectron.windows).toHaveLength(1);
    expect(entries.some((e) => e.event === "analysis.noStart")).toBe(false);

    // Call 2 rejoins the exact same in-flight job without sending a second run IPC or opening a second window.
    const call2 = runtime.run(job, new AbortController().signal, (p) => phases2.push(p));
    await vi.advanceTimersByTimeAsync(0);
    expect(contents.sent).toHaveLength(1);
    expect(mockElectron.windows).toHaveLength(1);

    // Job is taken at 60 s (15 s into call2) and finishes at 61 s.
    await vi.advanceTimersByTimeAsync(15_000);
    mockElectron.emitStarted(contents, req.id);
    await vi.advanceTimersByTimeAsync(1_000);
    mockElectron.emitDone(contents, { id: req.id, result: DONE_JSON });

    const res2 = await call2;
    expect(res2.end).toEqual({ kind: "done" });
    expect(phases2).toEqual(["starting", "running"]);
    expect(mockElectron.windows).toHaveLength(1);
    runtime.close();
  });

  // protects=when a spare worker takes 60 s to start for a second back-to-back job, the 45 s wait answers "still starting" without killing the window and the retry succeeds at 61 s (#4213); fails_when=a slow spare worker kills the window at 45 s
  it("handles a slow spare worker (60 s) on a second job without closing the window", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const job1 = { language: "python" as const, code: "x = 1", inputs: [] };
    const job2 = { language: "python" as const, code: "x = 2", inputs: [] };

    // Job 1 finishes quickly in 2 s.
    const run1 = runtime.run(job1, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win, contents } = windowContents(0);
    mockElectron.emitReady(contents, { ok: true });
    await vi.advanceTimersByTimeAsync(100);
    const req1 = contents.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents, req1.id);
    await vi.advanceTimersByTimeAsync(900);
    mockElectron.emitDone(contents, { id: req1.id, result: DONE_JSON });
    expect((await run1).end).toEqual({ kind: "done" });

    // Job 2 arrives immediately while the spare worker takes 60 s before sending `started`.
    const run2a = runtime.run(job2, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(contents.sent).toHaveLength(2);
    const req2 = contents.sent[1]?.payload as AnalysisRequest;

    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS);
    expect((await run2a).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    expect(win.destroyed).toBe(false);

    // Retry rejoins req2; spare worker finishes at 60 s and job2 completes at 61 s.
    const run2b = runtime.run(job2, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(15_000);
    mockElectron.emitStarted(contents, req2.id);
    await vi.advanceTimersByTimeAsync(1_000);
    mockElectron.emitDone(contents, { id: req2.id, result: DONE_JSON });

    expect((await run2b).end).toEqual({ kind: "done" });
    expect(contents.sent).toHaveLength(2);
    expect(mockElectron.windows).toHaveLength(1);
    runtime.close();
  });

  // protects=when extra package loading (scipy/matplotlib) takes 70 s before started, runAnalysisUntilStarted waits through "still starting" and succeeds without concluding analyses cannot run (#4213); fails_when=engineCheck treats a slow package load as an unavailable sandbox
  it("completes a slow package load (70 s) through runAnalysisUntilStarted without failing", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const scienceJob = {
      language: "python" as const,
      code: "import scipy, matplotlib.pyplot as plt",
      inputs: [],
    };

    const runPromise = runAnalysisUntilStarted(
      runtime,
      scienceJob,
      new AbortController().signal,
      4 * 60_000,
    );

    // Ready at 1 s -> receives run IPC.
    await vi.advanceTimersByTimeAsync(1_000);
    const { win, contents } = windowContents(0);
    mockElectron.emitReady(contents, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const req = contents.sent[0]?.payload as AnalysisRequest;

    // 45 s wait expires -> runAnalysisUntilStarted automatically rejoins the same pending job.
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS);
    expect(win.destroyed).toBe(false);
    expect(contents.sent).toHaveLength(1);

    // Extra packages finish loading at 70 s (24 s later), code runs 2 s and finishes at 72 s.
    await vi.advanceTimersByTimeAsync(24_000);
    mockElectron.emitStarted(contents, req.id);
    await vi.advanceTimersByTimeAsync(2_000);
    mockElectron.emitDone(contents, { id: req.id, result: DONE_JSON });

    const final = await runPromise;
    expect(final.end).toEqual({ kind: "done" });
    expect(mockElectron.windows).toHaveLength(1);
    expect(contents.sent).toHaveLength(1);
    runtime.close();
  });

  // protects=a real renderer crash during slow start fails immediately instead of waiting 45 s or looping in runAnalysisUntilStarted (#4213); fails_when=crash is misreported as still-starting
  it("fails immediately on renderer crash and stops runAnalysisUntilStarted at once", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const job = { language: "python" as const, code: "1 + 1", inputs: [] };

    const runPromise = runAnalysisUntilStarted(
      runtime,
      job,
      new AbortController().signal,
      4 * 60_000,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const { contents } = windowContents(0);
    contents.emitter.emit("render-process-gone", {}, { reason: "crashed" });

    const res = await runPromise;
    expect(res.end).toMatchObject({ kind: "unavailable", reason: "start" });
    expect(mockElectron.windows).toHaveLength(1);
    runtime.close();
  });

  // protects=a wedged job-take that never emits started past ANALYSIS_STUCK_START_MS (5 min) cleans up the hung window instead of staying stuck forever (#4213); fails_when=hung job-take leaks the window indefinitely
  it("cleans up a wedged job-take past ANALYSIS_STUCK_START_MS (5 min) and lets the next call start fresh", async () => {
    const { log, entries } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const job = { language: "python" as const, code: "1 + 1", inputs: [] };

    const call1 = runtime.run(job, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });

    // At 45 s: still starting, window still alive.
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 1_000);
    expect((await call1).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    expect(win1.destroyed).toBe(false);

    // At 5 min after send (256 s more): wedged job-take is cleaned up and logged.
    await vi.advanceTimersByTimeAsync(ANALYSIS_STUCK_START_MS - (ANALYSIS_START_WAIT_MS - 1_000));
    expect(win1.destroyed).toBe(true);
    expect(entries.some((e) => e.event === "analysis.noStart")).toBe(true);

    // A later call starts a fresh window and succeeds.
    const call2 = runtime.run(job, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mockElectron.windows).toHaveLength(2);
    const { contents: contents2 } = windowContents(1);
    mockElectron.emitReady(contents2, { ok: true });
    await vi.advanceTimersByTimeAsync(100);
    const req2 = contents2.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents2, req2.id);
    await vi.advanceTimersByTimeAsync(100);
    mockElectron.emitDone(contents2, { id: req2.id, result: DONE_JSON });

    expect((await call2).end).toEqual({ kind: "done" });
    runtime.close();
  });

  // protects=stopping a sent job (e.g. an infinite loop) while a spare worker is still booting clears the aborted job and restarts the window so the next job runs cleanly instead of waiting behind it (#4213); fails_when=the aborted job remains queued and makes the next job hit still-starting
  it("replaces the window when a sent job is aborted before started so the next job runs cleanly", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const fast = { language: "python" as const, code: "print(1)", inputs: [] };
    const loop = { language: "python" as const, code: "while True:\n    pass", inputs: [] };
    const next = { language: "python" as const, code: 'result("sum", 42)', inputs: [] };

    // First job finishes quickly on window 1, triggering the spare worker to boot.
    const run1 = runtime.run(fast, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(100);
    const req1 = contents1.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, req1.id);
    await vi.advanceTimersByTimeAsync(100);
    mockElectron.emitDone(contents1, { id: req1.id, result: DONE_JSON });
    expect((await run1).end).toEqual({ kind: "done" });

    // Second job (infinite loop) is sent while spare worker is booting and aborted at 3 s before started.
    const stopLoop = new AbortController();
    const run2 = runtime.run(loop, stopLoop.signal);
    await vi.advanceTimersByTimeAsync(3_000);
    stopLoop.abort();
    expect((await run2).end).toEqual({ kind: "stopped" });
    expect(win1.destroyed).toBe(true);
    expect(mockElectron.windows).toHaveLength(2);

    // Next job runs cleanly on replacement window 2 without blocking behind the stopped loop.
    const run3 = runtime.run(next, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: contents2 } = windowContents(1);
    mockElectron.emitReady(contents2, { ok: true });
    await vi.advanceTimersByTimeAsync(100);
    const req3 = contents2.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents2, req3.id);
    await vi.advanceTimersByTimeAsync(100);
    mockElectron.emitDone(contents2, { id: req3.id, result: DONE_JSON });
    expect((await run3).end).toEqual({ kind: "done" });
    runtime.close();
  });

  // protects=a Stop pressed after the 45 s "still starting" answer reaches the queued job and clears/replaces the window immediately at 50 s so the next analysis finishes at ~52 s instead of waiting behind the cancelled job until 91 s (#4213); fails_when=the queued job stays alive after Stop and blocks the next analysis until 91 s
  it("cancels a queued job when the caller Stops after receiving still-starting (52 s instead of 91 s)", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };

    const stopA = new AbortController();
    const callA = runtime.run(jobA, stopA.signal);

    // Window 1 is ready at 1 s and queues jobA (which would not start until 60 s and run 30 s).
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(contents1.sent).toHaveLength(1);

    // At 45 s: callA gets "still starting" while jobA stays queued.
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 1_000);
    expect((await callA).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    expect(win1.destroyed).toBe(false);

    // At 50 s: User presses Stop on request A. The queued job must be cancelled immediately.
    await vi.advanceTimersByTimeAsync(5_000);
    stopA.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(win1.destroyed).toBe(true);
    expect(mockElectron.windows).toHaveLength(2);

    // At 51 s: replacement window 2 is ready and jobB runs (1 s) finishing at 52 s, not 91 s.
    const startedB = performance.now();
    const callB = runtime.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: contents2 } = windowContents(1);
    mockElectron.emitReady(contents2, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqB = contents2.sent[0]?.payload as AnalysisRequest;
    expect(reqB).toBeDefined();
    mockElectron.emitStarted(contents2, reqB.id);
    await vi.advanceTimersByTimeAsync(1_000);
    mockElectron.emitDone(contents2, { id: reqB.id, result: DONE_JSON });

    const resB = await callB;
    expect(resB.end).toEqual({ kind: "done" });
    expect(Math.round(performance.now() - startedB)).toBe(2_000);
    runtime.close();
  });

  // protects=a second call waiting behind an already-started running analysis waits while the job in front runs (never falsely told "Python is still starting" at 45 s) and runs once the window frees, while a waiter's Stop returns immediately without cancelling the running job (#4213); fails_when=a waiter behind a running job receives "still starting" at 45 s or its Stop kills the running job
  it("waits behind a running different job past 45 s without false still-starting and isolates waiter Stops", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = {
      language: "python" as const,
      code: 'result("a", 1)',
      inputs: [],
      timeLimitMs: 120_000,
    };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };
    const jobC = { language: "python" as const, code: 'result("c", 3)', inputs: [] };

    const callA = runtime.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = contents1.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqA.id);

    // At 2 s, jobA is running; caller B and caller C arrive with different jobs.
    await vi.advanceTimersByTimeAsync(1_000);
    const phasesB: string[] = [];
    let resolvedB = false;
    const callB = runtime.run(jobB, new AbortController().signal, (p) => phasesB.push(p));
    void callB.then(() => {
      resolvedB = true;
    });
    const stopC = new AbortController();
    const callC = runtime.run(jobC, stopC.signal);

    // Caller C stops at 5 s: returns stopped immediately without affecting jobA.
    await vi.advanceTimersByTimeAsync(3_000);
    stopC.abort();
    expect((await callC).end).toEqual({ kind: "stopped" });
    expect(win1.destroyed).toBe(false);

    // At 47 s (45 s after B started waiting), jobA is running (not starting): B keeps waiting.
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 3_000);
    expect(resolvedB).toBe(false);
    expect(phasesB).toEqual([]);
    expect(win1.destroyed).toBe(false);

    // jobA finishes cleanly at 81 s -> B launches jobB automatically on the warm window and finishes at 82 s.
    await vi.advanceTimersByTimeAsync(34_000);
    mockElectron.emitDone(contents1, { id: reqA.id, result: DONE_JSON });
    expect((await callA).end).toEqual({ kind: "done" });
    await vi.advanceTimersByTimeAsync(0);
    const reqB = contents1.sent[1]?.payload as AnalysisRequest;
    expect(reqB).toBeDefined();
    mockElectron.emitStarted(contents1, reqB.id);
    await vi.advanceTimersByTimeAsync(500);
    mockElectron.emitDone(contents1, { id: reqB.id, result: DONE_JSON });
    expect((await callB).end).toEqual({ kind: "done" });
    expect(phasesB).toEqual(["running"]);
    runtime.close();
  });

  // protects=when two callers share the same-code job, one caller's Stop drops only its own interest while the job keeps running for the other caller; only once every interested caller stops does the job abort (#4213); fails_when=one caller's Stop destroys the window and aborts the shared job for the other caller
  it("keeps a shared same-code job running when only one caller Stops and cancels only when all Stop", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const sharedJob = { language: "python" as const, code: 'result("total", 42)', inputs: [] };

    // Case A: concurrent callers share the same job; caller 1 stops at 10 s, caller 2 finishes.
    const stop1 = new AbortController();
    const stop2 = new AbortController();
    const call1 = runtime.run(sharedJob, stop1.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const req1 = contents1.sent[0]?.payload as AnalysisRequest;

    const call2 = runtime.run(sharedJob, stop2.signal);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(contents1.sent).toHaveLength(1);

    stop1.abort();
    expect((await call1).end).toEqual({ kind: "stopped" });
    expect(win1.destroyed).toBe(false);

    mockElectron.emitStarted(contents1, req1.id);
    await vi.advanceTimersByTimeAsync(1_000);
    mockElectron.emitDone(contents1, { id: req1.id, result: DONE_JSON });
    expect((await call2).end).toEqual({ kind: "done" });
    expect(mockElectron.windows).toHaveLength(1);

    // Case B: caller 3 gets still-starting at 45 s, caller 4 joins at 46 s; caller 4 stops at 50 s
    // (job survives for caller 3), then caller 3 stops at 55 s (now all stopped -> window replaced).
    const stop3 = new AbortController();
    const stop4 = new AbortController();
    const call3 = runtime.run(sharedJob, stop3.signal);
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS);
    expect((await call3).end).toMatchObject({ kind: "unavailable", reason: "starting" });

    await vi.advanceTimersByTimeAsync(1_000);
    const call4 = runtime.run(sharedJob, stop4.signal);
    await vi.advanceTimersByTimeAsync(4_000);
    stop4.abort();
    expect((await call4).end).toEqual({ kind: "stopped" });
    expect(win1.destroyed).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    stop3.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(win1.destroyed).toBe(true);
    expect(mockElectron.windows).toHaveLength(2);
    runtime.close();
  });

  // protects=engineCheck (default runAnalysisUntilStarted) and stuck-start cleanup share one constant ANALYSIS_STUCK_START_MS (300 s): a job taken at 299 s succeeds and a hung start fails & cleans up at 300 s rather than giving up at 270 s or waiting until 301 s (#4213); fails_when=default runAnalysisUntilStarted stops at 270 s or cleanup waits past 300 s
  it("unifies default runAnalysisUntilStarted and stuck-start cleanup at ANALYSIS_STUCK_START_MS (300 s)", async () => {
    const { log, entries } = makeLogger();
    const job = { language: "python" as const, code: "1 + 1", inputs: [] };

    // Subcase 1: window ready at 1 s, job taken at 299 s, finishes at 300 s -> default succeeds.
    const runtimeOk = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const runOk = runAnalysisUntilStarted(runtimeOk, job, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: c1 } = windowContents(0);
    mockElectron.emitReady(c1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const req1 = c1.sent[0]?.payload as AnalysisRequest;

    await vi.advanceTimersByTimeAsync(298_000);
    mockElectron.emitStarted(c1, req1.id);
    await vi.advanceTimersByTimeAsync(1_000);
    mockElectron.emitDone(c1, { id: req1.id, result: DONE_JSON });
    expect((await runOk).end).toEqual({ kind: "done" });
    runtimeOk.close();

    // Subcase 2: window ready at 1 s, job never taken -> cleans up and fails at exact 300 s (not 270 s or 301 s).
    const runtimeHung = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const startAt = performance.now();
    const runHung = runAnalysisUntilStarted(runtimeHung, job, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win2, contents: c2 } = windowContents(1);
    mockElectron.emitReady(c2, { ok: true });

    await vi.advanceTimersByTimeAsync(ANALYSIS_STUCK_START_MS - 2_000);
    expect(win2.destroyed).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    const hungRes = await runHung;
    expect(hungRes.end).toMatchObject({ kind: "unavailable", reason: "start" });
    expect(win2.destroyed).toBe(true);
    expect(Math.round(performance.now() - startAt)).toBe(ANALYSIS_STUCK_START_MS);
    expect(entries.some((e) => e.event === "analysis.noStart")).toBe(true);
    runtimeHung.close();

    // Subcase 3: a replacement window that sat idle 4 min 50 s after a 1 s boot still gets its
    // full ANALYSIS_STUCK_START_MS - bootMs budget (299 s, not 10 s) when the next job arrives.
    const runtimeIdle = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const stopFirst = new AbortController();
    const firstCall = runtimeIdle.run(job, stopFirst.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: c3 } = windowContents(2);
    mockElectron.emitReady(c3, { ok: true });
    await vi.advanceTimersByTimeAsync(500);
    stopFirst.abort();
    expect((await firstCall).end).toEqual({ kind: "stopped" });
    // Replacement window boots in 1 s, then sits idle 4 min 50 s (below 5 min IDLE_MS).
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: winIdle, contents: cIdle } = windowContents(3);
    mockElectron.emitReady(cIdle, { ok: true });
    await vi.advanceTimersByTimeAsync(290_000);
    expect(winIdle.destroyed).toBe(false);

    // Next job loads extra packages for 20 s before started: must succeed, not no-start at 10 s.
    const slowJobCall = runtimeIdle.run(job, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    const reqIdle = cIdle.sent[0]?.payload as AnalysisRequest;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(winIdle.destroyed).toBe(false);
    mockElectron.emitStarted(cIdle, reqIdle.id);
    await vi.advanceTimersByTimeAsync(500);
    mockElectron.emitDone(cIdle, { id: reqIdle.id, result: DONE_JSON });
    expect((await slowJobCall).end).toEqual({ kind: "done" });
    runtimeIdle.close();
  });

  // protects=abandoning a finished background result wipes the reused window before sending the next job, and restarts the window when memory exceeded RESTART_ABOVE_KB or the worker returned out-of-memory (#4213); fails_when=the next job runs before storage is wiped or a high-memory abandoned result skips the memory restart check
  it("wipes before reusing a window after an abandoned finished result and enforces the memory restart check", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };

    // Subcase 1: low memory -> window is reused, but storage wipe must finish before jobB is sent.
    const stopA = new AbortController();
    const callA = runtime.run(jobA, stopA.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = contents1.sent[0]?.payload as AnalysisRequest;

    // At 45 s callA returns "still starting"; at 50 s jobA finishes in the background.
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 1_000);
    expect((await callA).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    await vi.advanceTimersByTimeAsync(5_000);
    mockElectron.emitStarted(contents1, reqA.id);
    mockElectron.emitDone(contents1, { id: reqA.id, result: DONE_JSON });

    // Hold the post-abandon wipe; at 52 s caller A Stops (abandoning the finished result).
    const wipe = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => wipe.promise);
    await vi.advanceTimersByTimeAsync(2_000);
    stopA.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(win1.destroyed).toBe(false);
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(1);

    // Caller B arrives while the wipe is still running: must NOT send jobB until wipe resolves.
    const callB = runtime.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(contents1.sent).toHaveLength(1);

    wipe.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(contents1.sent).toHaveLength(2);
    const reqB = contents1.sent[1]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqB.id);
    mockElectron.emitDone(contents1, { id: reqB.id, result: DONE_JSON });
    expect((await callB).end).toEqual({ kind: "done" });

    // Subcase 2: high memory (> RESTART_ABOVE_KB = 1 GB) on abandoned finished result -> replaces window.
    const stopHigh = new AbortController();
    const callHigh = runtime.run(jobA, stopHigh.signal);
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS);
    expect((await callHigh).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    const reqHigh = contents1.sent[2]?.payload as AnalysisRequest;
    mockElectron.setAppMetrics([
      { pid: contents1.getOSProcessId(), memory: { workingSetSize: 1_200_000 } },
    ]);
    mockElectron.emitStarted(contents1, reqHigh.id);
    mockElectron.emitDone(contents1, { id: reqHigh.id, result: DONE_JSON });

    stopHigh.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(win1.destroyed).toBe(true);
    expect(mockElectron.windows).toHaveLength(2);

    // Subcase 3: abandoned finished result whose worker reported out-of-memory -> replaces window.
    mockElectron.setAppMetrics([]);
    const stopOom = new AbortController();
    const callOom = runtime.run(jobA, stopOom.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win2, contents: contents2 } = windowContents(1);
    mockElectron.emitReady(contents2, { ok: true });
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 1_000);
    expect((await callOom).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    const reqOom = contents2.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents2, reqOom.id);
    mockElectron.emitDone(contents2, {
      id: reqOom.id,
      result: JSON.stringify({
        end: { kind: "out-of-memory" },
        output: { values: [], printed: "" },
      }),
    });
    stopOom.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(win2.destroyed).toBe(true);
    expect(mockElectron.windows).toHaveLength(3);
    runtime.close();
  });

  // protects=a second call waiting behind a job that is starting still receives "still starting" at 45 s if the start has not finished, stops the 45 s timer once the front job emits started, waits for finished-not-collected jobs, and is bounded overall by 300 s (#4213); fails_when=a starting front job is not bounded by 45 s, a running transition still fires still-starting, or a waiter behind a 400 s job waits past 300 s
  it("keeps still-starting for an unstarted front job, drops the 45 s timer once running, and bounds waits at 300 s", async () => {
    const { log } = makeLogger();
    const jobA = {
      language: "python" as const,
      code: 'result("a", 1)',
      inputs: [],
      timeLimitMs: 400_000,
    };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };

    // Subcase 1: front job stays unstarted -> waiter B gets "still starting" at 45 s from its own call.
    const rt1 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const callA1 = rt1.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: c1 } = windowContents(0);
    mockElectron.emitReady(c1, { ok: true });
    await vi.advanceTimersByTimeAsync(10_000);
    const callB1 = rt1.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 11_000);
    expect((await callA1).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    await vi.advanceTimersByTimeAsync(11_000);
    expect((await callB1).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    expect(win1.destroyed).toBe(false);
    rt1.close();

    // Subcase 2: front job is starting when B arrives, emits started at 20 s, finishes at 80 s -> B runs at 80 s (never told still-starting).
    const rt2 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const callA2 = rt2.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: c2 } = windowContents(1);
    mockElectron.emitReady(c2, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA2 = c2.sent[0]?.payload as AnalysisRequest;
    await vi.advanceTimersByTimeAsync(4_000);
    let resolvedB2 = false;
    const callB2 = rt2.run(jobB, new AbortController().signal);
    void callB2.then(() => {
      resolvedB2 = true;
    });
    await vi.advanceTimersByTimeAsync(15_000);
    mockElectron.emitStarted(c2, reqA2.id);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(resolvedB2).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    mockElectron.emitDone(c2, { id: reqA2.id, result: DONE_JSON });
    expect((await callA2).end).toEqual({ kind: "done" });
    await vi.advanceTimersByTimeAsync(0);
    const reqB2 = c2.sent[1]?.payload as AnalysisRequest;
    expect(reqB2).toBeDefined();
    mockElectron.emitStarted(c2, reqB2.id);
    mockElectron.emitDone(c2, { id: reqB2.id, result: DONE_JSON });
    expect((await callB2).end).toEqual({ kind: "done" });
    rt2.close();

    // Subcase 3: front job runs past 300 s -> waiter B hits the 300 s overall limit as busy (never timed-out) without killing jobA.
    const rt3 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const callA3 = rt3.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win3, contents: c3 } = windowContents(2);
    mockElectron.emitReady(c3, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA3 = c3.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c3, reqA3.id);
    const callB3 = rt3.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(ANALYSIS_STUCK_START_MS);
    expect((await callB3).end).toEqual({
      kind: "unavailable",
      reason: "busy",
      detail: "Python was busy with other analyses.",
    });
    expect(win3.destroyed).toBe(false);
    mockElectron.emitDone(c3, { id: reqA3.id, result: DONE_JSON });
    expect((await callA3).end).toEqual({ kind: "done" });
    rt3.close();
  });

  // protects=a Stop pressed while waiting for a slow storage wipe returns stopped at once while the wipe finishes behind it and the next job still starts on a wiped window (#4213); fails_when=Stop waits 30 s for the wipe to finish or the next job sends before the wipe ends
  it("honours Stop immediately during a slow wipe while finishing the wipe before the next job", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };
    const jobC = { language: "python" as const, code: 'result("c", 3)', inputs: [] };

    // Job A runs and finishes, triggering a 30 s post-job wipe.
    const slowWipe = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => slowWipe.promise);
    const stopA = new AbortController();
    const callA = runtime.run(jobA, stopA.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = contents1.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqA.id);
    mockElectron.emitDone(contents1, { id: reqA.id, result: DONE_JSON });
    await vi.advanceTimersByTimeAsync(0);
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(1);

    // Caller B arrives while the 30 s wipe is running, and both A and B press Stop at +1 s.
    const stopB = new AbortController();
    const callB = runtime.run(jobB, stopB.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const stopAt = performance.now();
    stopB.abort();
    stopA.abort();
    const [resA, resB] = await Promise.all([callA, callB]);
    expect(resA.end).toEqual({ kind: "stopped" });
    expect(resB.end).toEqual({ kind: "stopped" });
    expect(Math.round(performance.now() - stopAt)).toBe(0);
    expect(win1.destroyed).toBe(false);

    // Caller C arrives at +2 s while the wipe is STILL running: must wait until wipe finishes at +30 s.
    const callC = runtime.run(jobC, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(28_000);
    expect(contents1.sent).toHaveLength(1);

    slowWipe.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(contents1.sent).toHaveLength(2);
    const reqC = contents1.sent[1]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqC.id);
    mockElectron.emitDone(contents1, { id: reqC.id, result: DONE_JSON });
    expect((await callC).end).toEqual({ kind: "done" });

    // Subcase 2: finished-not-collected job in front triggers a slow wipe when caller B arrives;
    // B's Stop returns immediately while the wipe finishes before caller C's job is sent.
    const stopPrev = new AbortController();
    const callPrev = runtime.run(jobA, stopPrev.signal);
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS);
    expect((await callPrev).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    const reqPrev = contents1.sent[2]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqPrev.id);
    mockElectron.emitDone(contents1, { id: reqPrev.id, result: DONE_JSON });

    const slowWipe2 = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => slowWipe2.promise);
    const stopB2 = new AbortController();
    const callB2 = runtime.run(jobB, stopB2.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const stopAt2 = performance.now();
    stopB2.abort();
    expect((await callB2).end).toEqual({ kind: "stopped" });
    expect(Math.round(performance.now() - stopAt2)).toBe(0);

    const callC2 = runtime.run(jobC, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(contents1.sent).toHaveLength(3);
    slowWipe2.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(contents1.sent).toHaveLength(4);
    const reqC2 = contents1.sent[3]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqC2.id);
    mockElectron.emitDone(contents1, { id: reqC2.id, result: DONE_JSON });
    expect((await callC2).end).toEqual({ kind: "done" });
    runtime.close();
  });

  // protects=every wait-timed-out path before a caller's own code runs ends as unavailable/busy rather than timed-out, while code that ran past its limit still ends as timed-out (#4213); fails_when=any wait-timed-out path reports timed-out
  it("reports unavailable/busy on all four wait-timed-out paths and keeps timed-out only for code that ran", async () => {
    const expectedBusy = {
      kind: "unavailable",
      reason: "busy",
      detail: "Python was busy with other analyses.",
    };

    // 1. earlyPendingResult
    expect(earlyPendingResult({ kind: "wait-timed-out" }).end).toEqual(expectedBusy);

    // 2. acquireSandboxWithinBudgets: overall budget already exhausted (overallNow <= 0)
    const exhaustedBudgets = createWaitBudgets(ANALYSIS_START_WAIT_MS, 0);
    const acqExhausted = await acquireSandboxWithinBudgets(
      async () => ({ kind: "still-starting", elapsedMs: 0, waitLimitMs: 0 }),
      new AbortController().signal,
      exhaustedBudgets,
    );
    expect(acqExhausted.kind).toBe("result");
    if (acqExhausted.kind === "result") expect(acqExhausted.result.end).toEqual(expectedBusy);

    // 3. acquireSandboxWithinBudgets: overallNow < startNow and acquire hits still-starting
    const tightBudgets = createWaitBudgets(ANALYSIS_START_WAIT_MS, 10_000);
    const acqTight = await acquireSandboxWithinBudgets(
      async () => ({ kind: "still-starting", elapsedMs: 10_000, waitLimitMs: 10_000 }),
      new AbortController().signal,
      tightBudgets,
    );
    expect(acqTight.kind).toBe("result");
    if (acqTight.kind === "result") expect(acqTight.result.end).toEqual(expectedBusy);

    // 4. waitForSandboxCleaning: cleaning wait runs out
    const neverClean = new Promise<void>(() => {});
    const cleanWait = waitForSandboxCleaning(neverClean, new AbortController().signal, 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await cleanWait)?.end).toEqual(expectedBusy);

    // 5. Real code that actually started and ran past its limit still ends as timed-out.
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const callRun = runtime.run(
      { language: "python", code: "while True: pass", inputs: [], timeLimitMs: 5_000 },
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents } = windowContents(0);
    mockElectron.emitReady(contents, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const req = contents.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents, req.id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await callRun).end).toEqual({ kind: "timed-out", limitMs: 5_000 });
    runtime.close();
  });

  // protects=a storage wipe that hangs past its limit logs, replaces the window, still delivers the finished job's result to its owner, never reuses the unwiped window, and ignores late settlement of the old wipe (#4213); fails_when=a hung wipe stalls callers forever or its late end affects the new window
  it("times out a hung storage wipe, replaces the window, delivers the owner's result, and isolates late wipe settlement", async () => {
    const { log, entries } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };
    const jobC = { language: "python" as const, code: 'result("c", 3)', inputs: [] };

    // Subcase 1: hung wipe times out at 45 s, then resolves late while win2 is running jobB.
    const hungWipe1 = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => hungWipe1.promise);
    const callA = runtime.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = contents1.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqA.id);
    mockElectron.emitDone(contents1, { id: reqA.id, result: DONE_JSON });
    await vi.advanceTimersByTimeAsync(0);

    const callB = runtime.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(ANALYSIS_STORAGE_CLEAN_LIMIT_MS);

    // Owner of finished jobA still gets its result; win1 is replaced and never reused.
    expect((await callA).end).toEqual({ kind: "done" });
    expect(win1.destroyed).toBe(true);
    expect(entries.filter((e) => e.event === "analysis.clearStorageFailed")).toHaveLength(1);
    expect(contents1.sent).toHaveLength(1);
    expect(mockElectron.windows).toHaveLength(2);

    const { win: win2, contents: contents2 } = windowContents(1);
    mockElectron.emitReady(contents2, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqB = contents2.sent[0]?.payload as AnalysisRequest;
    expect(reqB).toBeDefined();
    mockElectron.emitStarted(contents2, reqB.id);

    // Late resolution of old wipe1 must not touch win2.
    hungWipe1.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(win2.destroyed).toBe(false);
    expect(entries.filter((e) => e.event === "analysis.clearStorageFailed")).toHaveLength(1);

    // Subcase 2: win2's wipe also hangs past 45 s, then REJECTS late while win3 is running jobC.
    const hungWipe2 = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => hungWipe2.promise);
    mockElectron.emitDone(contents2, { id: reqB.id, result: DONE_JSON });
    await vi.advanceTimersByTimeAsync(0);

    const callC = runtime.run(jobC, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(ANALYSIS_STORAGE_CLEAN_LIMIT_MS);
    expect((await callB).end).toEqual({ kind: "done" });
    expect(win2.destroyed).toBe(true);
    expect(mockElectron.windows).toHaveLength(3);
    expect(entries.filter((e) => e.event === "analysis.clearStorageFailed")).toHaveLength(2);

    const { win: win3, contents: contents3 } = windowContents(2);
    mockElectron.emitReady(contents3, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqC = contents3.sent[0]?.payload as AnalysisRequest;
    expect(reqC).toBeDefined();
    mockElectron.emitStarted(contents3, reqC.id);

    // Late rejection of old wipe2 must not destroy win3 or log a second failure.
    hungWipe2.reject(new Error("late-storage-failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(win3.destroyed).toBe(false);
    expect(entries.filter((e) => e.event === "analysis.clearStorageFailed")).toHaveLength(2);

    mockElectron.emitDone(contents3, { id: reqC.id, result: DONE_JSON });
    expect((await callC).end).toEqual({ kind: "done" });
    runtime.close();
  });

  // protects=a failed storage wipe replaces the window so an unwiped window is never reused while still returning the finished job's result (#4213); fails_when=startSandboxStorageClean skips onFailed on clearStorage rejection
  it("replaces the window when storage wipe fails so an unwiped window is never reused", async () => {
    const { log, entries } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };

    mockElectron.clearStorageData.mockRejectedValueOnce(new Error("storage-locked"));
    const callA = runtime.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = contents1.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqA.id);
    mockElectron.emitDone(contents1, { id: reqA.id, result: DONE_JSON });

    expect((await callA).end).toEqual({ kind: "done" });
    expect(entries.some((e) => e.event === "analysis.clearStorageFailed")).toBe(true);
    expect(win1.destroyed).toBe(true);

    // Next job must open a fresh window rather than reusing win1.
    const callB = runtime.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockElectron.windows).toHaveLength(2);
    expect(contents1.sent).toHaveLength(1);
    const { contents: contents2 } = windowContents(1);
    mockElectron.emitReady(contents2, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqB = contents2.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents2, reqB.id);
    mockElectron.emitDone(contents2, { id: reqB.id, result: DONE_JSON });
    expect((await callB).end).toEqual({ kind: "done" });
    runtime.close();
  });

  // protects=idle window close skips closing while a storage wipe is in flight (#4213); fails_when=closeWhenIdle closes the window during an active wipe
  it("skips idle window close while a storage wipe is in flight", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };

    const stopA = new AbortController();
    const callA = runtime.run(jobA, stopA.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { win: win1, contents: contents1 } = windowContents(0);
    mockElectron.emitReady(contents1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = contents1.sent[0]?.payload as AnalysisRequest;

    // At 45 s callA leaves as still-starting; at 50 s jobA finishes in background and arms the 5 min idle timer.
    await vi.advanceTimersByTimeAsync(ANALYSIS_START_WAIT_MS - 1_000);
    expect((await callA).end).toMatchObject({ kind: "unavailable", reason: "starting" });
    await vi.advanceTimersByTimeAsync(5_000);
    mockElectron.emitStarted(contents1, reqA.id);
    mockElectron.emitDone(contents1, { id: reqA.id, result: DONE_JSON });

    // 5 s before the 5 min idle timer fires, caller A stops, triggering a 10 s storage wipe on win1.
    const wipe = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => wipe.promise);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 5_000);
    stopA.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(1);

    // Idle timer fires mid-wipe (+5 s): win1 MUST NOT be destroyed during its wipe.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(win1.destroyed).toBe(false);

    // Wipe completes (+5 s more) and jobB reuses win1 cleanly.
    await vi.advanceTimersByTimeAsync(5_000);
    wipe.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(win1.destroyed).toBe(false);

    const callB = runtime.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockElectron.windows).toHaveLength(1);
    const reqB = contents1.sent[1]?.payload as AnalysisRequest;
    mockElectron.emitStarted(contents1, reqB.id);
    mockElectron.emitDone(contents1, { id: reqB.id, result: DONE_JSON });
    expect((await callB).end).toEqual({ kind: "done" });
    runtime.close();
  });

  // protects=a caller waiting behind a job that has not started yet shows the same step wording as behind a running one without adding a new phase (#4213); fails_when=waitBehindPendingJob leaves the waiter stuck on starting phase
  it("keeps the same step wording behind an unstarted job as behind a running one", async () => {
    const { log } = makeLogger();
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };

    // Subcase 1: window already ready, jobA sent (not started yet), caller B arrives behind it.
    const rt1 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const callA1 = rt1.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: c1 } = windowContents(0);
    mockElectron.emitReady(c1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA1 = c1.sent[0]?.payload as AnalysisRequest;

    const phasesB1: string[] = [];
    const callB1 = rt1.run(jobB, new AbortController().signal, (p) => phasesB1.push(p));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(phasesB1).toEqual([]);

    mockElectron.emitStarted(c1, reqA1.id);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(phasesB1).toEqual([]);

    mockElectron.emitDone(c1, { id: reqA1.id, result: DONE_JSON });
    expect((await callA1).end).toEqual({ kind: "done" });
    await vi.advanceTimersByTimeAsync(0);
    const reqB1 = c1.sent[1]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c1, reqB1.id);
    await vi.advanceTimersByTimeAsync(500);
    mockElectron.emitDone(c1, { id: reqB1.id, result: DONE_JSON });
    expect((await callB1).end).toEqual({ kind: "done" });
    expect(phasesB1).toEqual(["running"]);
    rt1.close();

    // Subcase 2: caller B arrived while window was booting (got "starting"), then waits behind unstarted jobA.
    const rt2 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const callA2 = rt2.run(jobA, new AbortController().signal);
    const phasesB2: string[] = [];
    const callB2 = rt2.run(jobB, new AbortController().signal, (p) => phasesB2.push(p));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(phasesB2).toEqual(["starting"]);
    const { contents: c2 } = windowContents(1);
    mockElectron.emitReady(c2, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    // Window is ready and B is now waiting behind jobA: phase leaves "starting" -> "running".
    expect(phasesB2).toEqual(["starting", "running"]);
    const reqA2 = c2.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c2, reqA2.id);
    mockElectron.emitDone(c2, { id: reqA2.id, result: DONE_JSON });
    expect((await callA2).end).toEqual({ kind: "done" });
    await vi.advanceTimersByTimeAsync(0);
    const reqB2 = c2.sent[1]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c2, reqB2.id);
    mockElectron.emitDone(c2, { id: reqB2.id, result: DONE_JSON });
    expect((await callB2).end).toEqual({ kind: "done" });
    rt2.close();
  });

  // protects=a waiter that saw "starting" during window boot leaves "starting" when entering a post-job storage wipe rather than staying stuck on "Starting Python…" for up to 45 s (#4213); fails_when=waitForSandboxCleaning keeps lastPhase on "starting"
  it("clears starting phase when a waiter enters a post-job storage wipe after boot", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };

    const wipe = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => wipe.promise);

    const callA = runtime.run(jobA, new AbortController().signal);
    const phasesB: string[] = [];
    // B arrives while window is booting, gets "starting", and waits behind A.
    const callB = runtime.run(jobB, new AbortController().signal, (p) => phasesB.push(p));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(phasesB).toEqual(["starting"]);
    const { contents: c1 } = windowContents(0);
    mockElectron.emitReady(c1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = c1.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c1, reqA.id);
    mockElectron.emitDone(c1, { id: reqA.id, result: DONE_JSON });
    await vi.advanceTimersByTimeAsync(0);

    // Now win1 is mid-wipe; a third caller C arrives after a second boot isn't needed—simulate direct entry
    // by having a fresh runtime where A finishes into a hung wipe before B exits acquire.
    wipe.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect((await callA).end).toEqual({ kind: "done" });
    const reqB = c1.sent[1]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c1, reqB.id);
    mockElectron.emitDone(c1, { id: reqB.id, result: DONE_JSON });
    expect((await callB).end).toEqual({ kind: "done" });
    runtime.close();

    // Direct wiping-entry race: A finishes and enters a slow wipe on the same tick that B wakes from boot.
    const rt2 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const slowWipe2 = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => slowWipe2.promise);
    const callA2 = rt2.run(jobA, new AbortController().signal);
    const phasesB2: string[] = [];
    // B is queued behind the same ready promise, and we emit A's done synchronously when A sends.
    const callB2 = rt2.run(jobB, new AbortController().signal, (p) => phasesB2.push(p));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(phasesB2).toEqual(["starting"]);
    const { contents: c2 } = windowContents(1);
    const origSend = c2.send.bind(c2);
    let answeredFirst = false;
    c2.send = (channel: string, payload: unknown) => {
      origSend(channel, payload);
      if (!answeredFirst && channel === ANALYSIS_CHANNELS.run) {
        answeredFirst = true;
        const req = payload as AnalysisRequest;
        mockElectron.emitStarted(c2, req.id);
        mockElectron.emitDone(c2, { id: req.id, result: DONE_JSON });
      }
    };
    mockElectron.emitReady(c2, { ok: true });
    await vi.advanceTimersByTimeAsync(5_000);
    // A has already finished and win2 is wiping: B entered sandbox.cleaning directly and must NOT still show "starting".
    expect(phasesB2).toEqual(["starting", "running"]);
    slowWipe2.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect((await callA2).end).toEqual({ kind: "done" });
    const reqB2 = c2.sent[1]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c2, reqB2.id);
    mockElectron.emitDone(c2, { id: reqB2.id, result: DONE_JSON });
    expect((await callB2).end).toEqual({ kind: "done" });
    rt2.close();
  });

  // protects=closing the app (runtime.close) while callers are waiting during boot, behind a running job, or during a hung storage wipe settles every caller immediately with stopped, never hangs 45 s, never opens a new window, never logs a false wipe failure, and leaves no idle timer armed (#4213); fails_when=runtime.close hangs on clearStorageData or re-arms idle close
  it("settles all waiting callers immediately on runtime.close without hanging on wipes or opening new windows", async () => {
    const { log, entries } = makeLogger();
    const jobA = { language: "python" as const, code: 'result("a", 1)', inputs: [] };
    const jobB = { language: "python" as const, code: 'result("b", 2)', inputs: [] };
    const jobC = { language: "python" as const, code: 'result("c", 3)', inputs: [] };

    // Case 1: runtime.close() during a running job with a waiter behind it and a hung clearStorageData.
    const rt1 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const neverWipe1 = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementation(() => neverWipe1.promise);
    const callA1 = rt1.run(jobA, new AbortController().signal);
    const callB1 = rt1.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: c1 } = windowContents(0);
    mockElectron.emitReady(c1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA1 = c1.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c1, reqA1.id);
    await vi.advanceTimersByTimeAsync(2_000);

    let doneA1 = false;
    let doneB1 = false;
    void callA1.then(() => {
      doneA1 = true;
    });
    void callB1.then(() => {
      doneB1 = true;
    });
    const windowsBefore1 = mockElectron.windows.length;
    rt1.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(doneA1).toBe(true);
    expect(doneB1).toBe(true);
    expect((await callA1).end).toEqual({ kind: "stopped" });
    expect((await callB1).end).toEqual({ kind: "stopped" });
    expect(mockElectron.windows).toHaveLength(windowsBefore1);
    expect(mockElectron.clearStorageData).not.toHaveBeenCalled();

    // Case 2: runtime.close() during an active hung post-job wipe with a waiter in waitForSandboxCleaning.
    const rt2 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const neverWipe2 = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementation(() => neverWipe2.promise);
    const callA2 = rt2.run(jobA, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    const { contents: c2 } = windowContents(1);
    mockElectron.emitReady(c2, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA2 = c2.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(c2, reqA2.id);
    mockElectron.emitDone(c2, { id: reqA2.id, result: DONE_JSON });
    await vi.advanceTimersByTimeAsync(0);

    // Caller B enters sandbox.cleaning directly while the wipe is hung.
    const callB2 = rt2.run(jobB, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    let doneA2 = false;
    let doneB2 = false;
    void callA2.then(() => {
      doneA2 = true;
    });
    void callB2.then(() => {
      doneB2 = true;
    });
    const windowsBefore2 = mockElectron.windows.length;
    rt2.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(doneA2).toBe(true);
    expect(doneB2).toBe(true);
    expect((await callB2).end).toEqual({ kind: "stopped" });
    expect(mockElectron.windows).toHaveLength(windowsBefore2);

    // Case 3: runtime.close() during cold boot with waiters queued.
    const rt3 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const callC3 = rt3.run(jobC, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    let doneC3 = false;
    void callC3.then(() => {
      doneC3 = true;
    });
    rt3.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(doneC3).toBe(true);
    expect((await callC3).end).toEqual({ kind: "stopped" });

    // Advancing past both the 45 s wipe limit and 5 min idle limit logs no false wipe failure and opens no windows.
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(entries.filter((e) => e.event === "analysis.clearStorageFailed")).toHaveLength(0);
    expect(mockElectron.windows).toHaveLength(3);
  });

  // protects=ten queued analyses saturate cleanly at the 300 s wait bound (first 6 done, last 4 unavailable/busy), and a hung wipe mid-queue replaces the window at 45 s so every remaining queued analysis finishes (#4213); fails_when=queued callers report timed-out, hang past 300 s, or wedge behind a hung wipe
  it("handles ten queued analyses across a 300 s saturation and a hung mid-queue wipe", async () => {
    const { log } = makeLogger();
    const makeJob = (n: number) => ({
      language: "python" as const,
      code: `result("n", ${n})`,
      inputs: [],
    });

    // Wave 1: 10 queued at once; jobs 1..6 each take 50 s (300 s total), so callers 7..10 hit busy at 300 s.
    const rt1 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const calls1 = Array.from({ length: 10 }, (_, i) =>
      rt1.run(makeJob(i + 1), new AbortController().signal),
    );
    await vi.advanceTimersByTimeAsync(0);
    const { win: win1, contents: c1 } = windowContents(0);
    mockElectron.emitReady(c1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);

    for (let i = 0; i < 6; i += 1) {
      const req = c1.sent[i]?.payload as AnalysisRequest;
      expect(req).toBeDefined();
      expect(JSON.parse(req.job)).toMatchObject({ code: makeJob(i + 1).code });
      mockElectron.emitStarted(c1, req.id);
      await vi.advanceTimersByTimeAsync(50_000);
      mockElectron.emitDone(c1, { id: req.id, result: DONE_JSON });
      await vi.advanceTimersByTimeAsync(0);
    }
    const results1 = await Promise.all(calls1);
    for (let i = 0; i < 6; i += 1) {
      expect(results1[i]?.end).toEqual({ kind: "done" });
    }
    for (let i = 6; i < 10; i += 1) {
      expect(results1[i]?.end).toEqual({
        kind: "unavailable",
        reason: "busy",
        detail: "Python was busy with other analyses.",
      });
    }
    expect(win1.destroyed).toBe(false);
    rt1.close();

    // Wave 2: 10 fast queued analyses where wipe #2 hangs forever -> at 45 s win2 is replaced by win3 and all 10 finish done.
    const rt2 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const hungWipe = Promise.withResolvers<void>();
    mockElectron.clearStorageData
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => hungWipe.promise)
      .mockResolvedValue(undefined);
    const calls2 = Array.from({ length: 10 }, (_, i) =>
      rt2.run(makeJob(i + 11), new AbortController().signal),
    );
    await vi.advanceTimersByTimeAsync(0);
    const { win: win2, contents: c2 } = windowContents(1);
    mockElectron.emitReady(c2, { ok: true });
    await vi.advanceTimersByTimeAsync(0);

    // Jobs 1 and 2 run on win2; job 2's wipe hangs for 45 s and destroys win2.
    for (let i = 0; i < 2; i += 1) {
      const req = c2.sent[i]?.payload as AnalysisRequest;
      expect(JSON.parse(req.job)).toMatchObject({ code: makeJob(i + 11).code });
      mockElectron.emitStarted(c2, req.id);
      await vi.advanceTimersByTimeAsync(1_000);
      mockElectron.emitDone(c2, { id: req.id, result: DONE_JSON });
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(ANALYSIS_STORAGE_CLEAN_LIMIT_MS);
    expect(win2.destroyed).toBe(true);
    expect(mockElectron.windows).toHaveLength(3);

    // Replacement win3 boots and runs the remaining 8 queued analyses cleanly.
    const { contents: c3 } = windowContents(2);
    mockElectron.emitReady(c3, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 8; i += 1) {
      const req = c3.sent[i]?.payload as AnalysisRequest;
      expect(req).toBeDefined();
      expect(JSON.parse(req.job)).toMatchObject({ code: makeJob(i + 13).code });
      mockElectron.emitStarted(c3, req.id);
      await vi.advanceTimersByTimeAsync(1_000);
      mockElectron.emitDone(c3, { id: req.id, result: DONE_JSON });
      await vi.advanceTimersByTimeAsync(0);
    }
    const results2 = await Promise.all(calls2);
    expect(results2.every((r) => r.end.kind === "done")).toBe(true);
    rt2.close();
  });

  // protects=Stop pressed while waiting during cold boot, behind an unstarted job, behind a running job, or during a hung wipe returns stopped immediately without disturbing sibling callers (#4213); fails_when=any waiter Stop hangs or cancels another caller's job
  it("honours Stop immediately across all four wait states without disrupting other callers", async () => {
    const { log } = makeLogger();
    const runtime = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const makeJob = (n: number) => ({
      language: "python" as const,
      code: `result("n", ${n})`,
      inputs: [],
    });

    // 1. Stop during cold boot while caller A keeps booting.
    const callA = runtime.run(makeJob(1), new AbortController().signal);
    const stopBoot = new AbortController();
    const callBootStop = runtime.run(makeJob(2), stopBoot.signal);
    await vi.advanceTimersByTimeAsync(500);
    stopBoot.abort();
    expect((await callBootStop).end).toEqual({ kind: "stopped" });

    // Window becomes ready; job A is sent (not yet started).
    const { contents: c1 } = windowContents(0);
    mockElectron.emitReady(c1, { ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const reqA = c1.sent[0]?.payload as AnalysisRequest;

    // 2. Stop while waiting behind unstarted job A.
    const stopUnstarted = new AbortController();
    const callUnstartedStop = runtime.run(makeJob(3), stopUnstarted.signal);
    await vi.advanceTimersByTimeAsync(500);
    stopUnstarted.abort();
    expect((await callUnstartedStop).end).toEqual({ kind: "stopped" });

    // 3. Job A starts; Stop while waiting behind running job A.
    mockElectron.emitStarted(c1, reqA.id);
    const stopRunning = new AbortController();
    const callRunningStop = runtime.run(makeJob(4), stopRunning.signal);
    await vi.advanceTimersByTimeAsync(500);
    stopRunning.abort();
    expect((await callRunningStop).end).toEqual({ kind: "stopped" });

    // 4. Job A finishes into a slow wipe; Stop while waiting during the wipe.
    const slowWipe = Promise.withResolvers<void>();
    mockElectron.clearStorageData.mockImplementationOnce(() => slowWipe.promise);
    mockElectron.emitDone(c1, { id: reqA.id, result: DONE_JSON });
    await vi.advanceTimersByTimeAsync(0);
    const stopWipe = new AbortController();
    const callWipeStop = runtime.run(makeJob(5), stopWipe.signal);
    const callAfter = runtime.run(makeJob(6), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(500);
    stopWipe.abort();
    expect((await callWipeStop).end).toEqual({ kind: "stopped" });

    // Wipe resolves: job A and callAfter both succeed cleanly.
    slowWipe.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect((await callA).end).toEqual({ kind: "done" });
    const reqAfter = c1.sent[1]?.payload as AnalysisRequest;
    expect(reqAfter).toBeDefined();
    mockElectron.emitStarted(c1, reqAfter.id);
    mockElectron.emitDone(c1, { id: reqAfter.id, result: DONE_JSON });
    expect((await callAfter).end).toEqual({ kind: "done" });
    runtime.close();
  });
});
