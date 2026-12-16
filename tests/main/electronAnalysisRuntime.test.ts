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
  contents?: FakeWebContents;
  contentView: { addChildView: ReturnType<typeof vi.fn> };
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

  class MockWebContentsView {
    webContents: FakeWebContents;
    constructor() {
      const id = nextWinId;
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
      this.webContents = contents;
      lastViewContents = contents;
    }
  }

  class MockBaseWindow {
    id = nextWinId++;
    destroyed = false;
    contents: FakeWebContents | undefined;
    contentView = {
      addChildView: vi.fn((view: MockWebContentsView) => {
        this.contents = view.webContents;
      }),
    };
    constructor() {
      windows.push(this as unknown as FakeWindow);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
    };
  }

  return {
    ipcEmitter,
    windows,
    getLastContents: () => lastViewContents,
    reset() {
      ipcEmitter.clear();
      windows.length = 0;
      nextWinId = 1;
      lastViewContents = null;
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
        getAppMetrics: () => [],
      },
      BaseWindow: MockBaseWindow,
      WebContentsView: MockWebContentsView,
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
          clearStorageData: vi.fn(async () => undefined),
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
});
