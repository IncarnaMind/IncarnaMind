/**
 * Verifies the hidden Pyodide analysis sandbox uses a `BrowserWindow` with
 * `paintWhenInitiallyHidden: true`, `backgroundThrottling: false`, `skipTaskbar: true`,
 * `focusable: false`, registers itself with `isAnalysisWindow`, and skips the redundant
 * pre-load `clearStorageData()` on a brand-new never-used in-memory session while still
 * clearing storage after every job and before reopening subsequent windows.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../../src/core";
import {
  ANALYSIS_CHANNELS,
  ANALYSIS_ORIGIN,
  type AnalysisRequest,
} from "../../src/shared/analysisWindow";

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

interface FakeBrowserWindow {
  id: number;
  options: BrowserWindowConstructorOptions;
  destroyed: boolean;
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
  const windows: FakeBrowserWindow[] = [];
  let nextWinId = 1;
  const clearStorageData = vi.fn(async (): Promise<void> => undefined);
  const makeSession = () => ({
    protocol: { handle: vi.fn() },
    webRequest: { onBeforeRequest: vi.fn() },
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    on: vi.fn(),
    clearStorageData,
  });
  let currentSession = makeSession();

  class MockBrowserWindow {
    id = nextWinId++;
    options: BrowserWindowConstructorOptions;
    destroyed = false;
    webContents: FakeWebContents;
    constructor(options: BrowserWindowConstructorOptions = {}) {
      this.options = options;
      const id = this.id;
      const emitter = createEmitter();
      const contents: FakeWebContents = {
        id,
        destroyed: false,
        sent: [],
        emitter,
        setAudioMuted: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        on: (event, listener) => emitter.on(event, listener),
        once: (event, listener) => emitter.once(event, listener),
        loadURL: vi.fn(async () => undefined),
        isDestroyed: () => contents.destroyed,
        close: () => {
          contents.destroyed = true;
        },
        getOSProcessId: () => 20_000 + id,
        send: (channel, payload) => {
          contents.sent.push({ channel, payload });
        },
      };
      this.webContents = contents;
      windows.push(this as unknown as FakeBrowserWindow);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
      this.webContents.destroyed = true;
    };
  }

  return {
    windows,
    clearStorageData,
    reset() {
      ipcEmitter.clear();
      windows.length = 0;
      nextWinId = 1;
      clearStorageData.mockReset();
      clearStorageData.mockResolvedValue(undefined);
      currentSession = makeSession();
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
        isPackaged: true,
        getVersion: () => "0.1.0-test",
        commandLine: { hasSwitch: () => false },
        getAppMetrics: () => [],
      },
      BrowserWindow: MockBrowserWindow,
      ipcMain: {
        on: (channel: string, listener: (...args: unknown[]) => void) =>
          ipcEmitter.on(channel, listener),
        off: (channel: string, listener: (...args: unknown[]) => void) =>
          ipcEmitter.off(channel, listener),
      },
      net: { fetch: vi.fn() },
      session: {
        fromPartition: () => currentSession,
      },
    },
  };
});

vi.mock("electron", () => mockElectron.module);

import { createElectronAnalysisRuntime, isAnalysisWindow } from "../../src/main/analysis";
import { isAppWindow, isListeningWindow } from "../../src/main/windowRoles";

const DONE_JSON = JSON.stringify({
  end: { kind: "done" },
  output: { values: [{ name: "n", value: 1 }], printed: "" },
});

const noopLog: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("analysis sandbox BrowserWindow priority and initial storage wipe", () => {
  let folder = "";

  beforeEach(() => {
    mockElectron.reset();
    folder = mkdtempSync(join(tmpdir(), "incarnamind-analysis-win-"));
    writeFileSync(
      join(folder, "packages.json"),
      JSON.stringify({ pyodide: "0.27.0", python: "3.13.0", packages: [] }),
    );
  });

  afterEach(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  // protects=analysis sandbox uses BrowserWindow({ show: false, paintWhenInitiallyHidden: true, skipTaskbar: true, focusable: false, webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false } }), marks itself via isAnalysisWindow, skips pre-load clearStorageData on a brand-new in-memory partition, and still clears storage after each job and before subsequent opens; fails_when=BaseWindow demotes macOS renderer to PRI 4 / App Nap or storage is not cleared between jobs
  it("opens a hidden non-throttled BrowserWindow, tags isAnalysisWindow, and skips only the redundant first-open storage wipe", async () => {
    const runtime = createElectronAnalysisRuntime({ log: noopLog, rendererUrl: undefined, folder });
    const job = { language: "python" as const, code: 'result("n", 1)', inputs: [] };

    const run1 = runtime.run(job, new AbortController().signal);
    await Promise.resolve();
    expect(mockElectron.windows).toHaveLength(1);

    const win1 = mockElectron.windows[0];
    if (!win1) throw new Error("Expected first analysis BrowserWindow");
    const appWin = {} as unknown as BrowserWindow;
    expect(isAnalysisWindow(win1 as unknown as BrowserWindow)).toBe(true);
    expect(isAnalysisWindow(appWin)).toBe(false);
    expect(isAppWindow(win1 as unknown as BrowserWindow)).toBe(false);
    expect(isListeningWindow(win1 as unknown as BrowserWindow)).toBe(false);
    expect(isAppWindow(appWin)).toBe(true);
    expect(isListeningWindow(appWin)).toBe(true);
    expect(win1.webContents.setAudioMuted).toHaveBeenCalledWith(true);
    expect(win1.webContents.setWindowOpenHandler).toHaveBeenCalledTimes(1);
    const openHandler = win1.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as () => {
      action: string;
    };
    expect(openHandler()).toEqual({ action: "deny" });
    for (const blocked of ["will-navigate", "will-redirect", "will-attach-webview"]) {
      const preventDefault = vi.fn();
      win1.webContents.emitter.emit(blocked, { preventDefault });
      expect(preventDefault, `${blocked} must be refused`).toHaveBeenCalledTimes(1);
    }
    const blockedFrame = { url: "https://example.com/", preventDefault: vi.fn() };
    win1.webContents.emitter.emit("will-frame-navigate", blockedFrame);
    expect(blockedFrame.preventDefault).toHaveBeenCalledTimes(1);
    const ownFrame = { url: `${ANALYSIS_ORIGIN}/analysis.html`, preventDefault: vi.fn() };
    win1.webContents.emitter.emit("will-frame-navigate", ownFrame);
    expect(ownFrame.preventDefault).toHaveBeenCalledTimes(0);
    expect(win1.options).toMatchObject({
      show: false,
      paintWhenInitiallyHidden: true,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        devTools: false,
        backgroundThrottling: false,
        spellcheck: false,
        disableDialogs: true,
      },
    });

    // Brand-new in-memory partition loads directly without blocking on clearStorageData().
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(0);
    expect(win1.webContents.loadURL).toHaveBeenCalledTimes(1);

    mockElectron.emitReady(win1.webContents, { ok: true });
    await flush();
    const req1 = win1.webContents.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(win1.webContents, req1.id);
    mockElectron.emitDone(win1.webContents, { id: req1.id, result: DONE_JSON });

    expect((await run1).end).toEqual({ kind: "done" });
    // After the job finishes, storage IS cleared.
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(1);

    // Reopening a second window after a mid-job crash clears storage before loading the page.
    const crashedRun = runtime.run(job, new AbortController().signal);
    await flush();
    win1.webContents.emitter.emit("render-process-gone", {}, { reason: "crashed" });
    expect((await crashedRun).end).toEqual({ kind: "crashed" });
    await flush();
    expect(mockElectron.windows).toHaveLength(2);
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(2);
    const win2 = mockElectron.windows[1];
    if (!win2) throw new Error("Expected second analysis BrowserWindow");
    expect(win2.webContents.loadURL).toHaveBeenCalledTimes(1);
    expect(isAnalysisWindow(win2 as unknown as BrowserWindow)).toBe(true);
    mockElectron.emitReady(win2.webContents, { ok: true });
    await flush();
    const run2 = runtime.run(job, new AbortController().signal);
    await flush();
    const req2 = win2.webContents.sent[0]?.payload as AnalysisRequest;
    mockElectron.emitStarted(win2.webContents, req2.id);
    mockElectron.emitDone(win2.webContents, { id: req2.id, result: DONE_JSON });
    expect((await run2).end).toEqual({ kind: "done" });
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(3);

    runtime.close();

    // A second runtime sharing the same in-memory partition still wipes before its first load.
    const runtime2 = createElectronAnalysisRuntime({
      log: noopLog,
      rendererUrl: undefined,
      folder,
    });
    const run3 = runtime2.run(job, new AbortController().signal);
    await flush();
    expect(mockElectron.clearStorageData).toHaveBeenCalledTimes(4);
    runtime2.close();
    expect((await run3).end).toEqual({ kind: "stopped" });
  });

  // protects=closing the analysis window while pre-load clearStorageData is still pending skips loadURL and logs no pageFailed error; fails_when=loadURL runs on a destroyed webContents after close
  it("skips loadURL without logging an error if closed while clearStorageData is pending", async () => {
    const errors: Array<{ event: string; fields?: Record<string, unknown> }> = [];
    const log: Logger = {
      info: () => undefined,
      warn: () => undefined,
      error: (event, fields) => {
        errors.push({ event, fields });
      },
    };
    const runtime1 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const job = { language: "python" as const, code: 'result("n", 1)', inputs: [] };

    // Mark the partition as used via a first open + close.
    const first = runtime1.run(job, new AbortController().signal);
    await Promise.resolve();
    runtime1.close();
    await first;

    let releaseClear: () => void = () => undefined;
    mockElectron.clearStorageData.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseClear = resolve;
        }),
    );

    const runtime2 = createElectronAnalysisRuntime({ log, rendererUrl: undefined, folder });
    const second = runtime2.run(job, new AbortController().signal);
    await Promise.resolve();
    const win2 = mockElectron.windows[1];
    if (!win2) throw new Error("Expected second analysis BrowserWindow");
    runtime2.close();
    releaseClear();
    await Promise.resolve();
    await Promise.resolve();
    await second;

    expect(win2.webContents.loadURL).toHaveBeenCalledTimes(0);
    expect(errors.filter((e) => e.event === "analysis.pageFailed")).toEqual([]);
  });
});
