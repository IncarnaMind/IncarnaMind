/**
 * The core's `AnalysisRuntime` (ADR-0023): Python runs in Pyodide, in module
 * Workers of a hidden page, a fresh one for each job, with a spare kept
 * ready. The page is sandboxed, with no Node, in a session of its own that
 * serves only the page and the bundled Python files, each under a
 * Content-Security-Policy that allows no network, and cancels every other
 * request; permissions, navigation, new windows and downloads are refused, and
 * its storage is cleared after each job. It starts with the first job and
 * closes when idle. A job that runs past its time, is stopped or runs out of
 * memory, or a page that goes, ends the window, and another starts.
 */
import { join } from "node:path";
import {
  app,
  BaseWindow,
  type CustomScheme,
  type IpcMainEvent,
  ipcMain,
  type Session,
  type WebContents,
  WebContentsView,
} from "electron";
import type { AnalysisRuntime, Logger } from "../core";
import { isRecord } from "../core/errors";
import {
  ANALYSIS_LIMITS,
  ANALYSIS_TIME_LIMIT_MS,
  type AnalysisEnd,
  type AnalysisJob,
  type AnalysisResult,
  endedBefore,
} from "../shared/analysis";
import {
  ANALYSIS_CHANNELS,
  ANALYSIS_ORIGIN,
  ANALYSIS_SCHEME,
  type AnalysisReady,
  type AnalysisReply,
  type AnalysisRequest,
  MAX_REPLY_CHARACTERS,
} from "../shared/analysisWindow";
import helper from "../shared/incarnamind.py?raw";
import {
  awaitPendingAnalysisJob,
  type PendingAnalysisJob,
  resolveAnalysisOutcome,
  startPendingAnalysisJob,
  stillStartingAnalysisResult,
} from "./analysisJobWait";
import { sandboxOff } from "./analysisPaths";
import { prepareAnalysisSession } from "./analysisSession";
import {
  ANALYSIS_START_WAIT_MS,
  ANALYSIS_STUCK_START_MS,
  type AnalysisStartHandle,
  analysisVersionsIn,
  createAnalysisStartCoordinator,
} from "./analysisStart";

/** Registered with the app's other privileged schemes, before it is ready (index.ts). */
export const ANALYSIS_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: ANALYSIS_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true },
};

const START_LIMIT_MS = ANALYSIS_START_WAIT_MS;
/** The window and its spare interpreter wait this long for the next job before they close, freeing their memory. */
const IDLE_MS = 5 * 60_000;
/** Past this, a job is ended as out of memory, well before WebAssembly's 4 GB would let Python run out. */
const MEMORY_LIMIT_KB = 2 * 1024 * 1024;
/** WebAssembly memory never shrinks: past this after a job, the window starts again to give it back. */
const RESTART_ABOVE_KB = 1024 * 1024;
const MEMORY_CHECK_MS = 250;

export interface ElectronAnalysisOptions {
  log: Logger;
  /** The dev server's address in development; the built page otherwise. */
  rendererUrl: string | undefined;
  /** Where Pyodide's files and the packages are: `resources/python`, as `npm run build` fills it. */
  folder: string;
}

interface Sandbox {
  window: BaseWindow;
  contents: WebContents;
  ready: Promise<AnalysisReady>;
  readyDone: boolean;
  replies: Map<number, (reply: AnalysisReply) => void>;
  /** The job waiting for its interpreter to take it. */
  starts: Map<number, () => void>;
  /** Resolves with why the page went: "closed" when it was ended here. */
  gone: Promise<string>;
  /** Job currently awaiting `started` / completion in this window (retained across 45 s waits). */
  pendingJob: PendingAnalysisJob | null;
  end(reason: string): void;
}

export function createElectronAnalysisRuntime(options: ElectronAnalysisOptions): AnalysisRuntime {
  const { log } = options;
  const versions = analysisVersionsIn(options.folder, helper, app.getVersion(), log);
  const unavailable = (): Extract<AnalysisEnd, { kind: "unavailable" }> | undefined => {
    if (!versions) {
      return {
        kind: "unavailable",
        reason: "missing",
        detail: `No Python files in ${options.folder}.`,
      };
    }
    // With Chromium's sandbox off for every renderer, nothing would keep the code from this computer.
    if (sandboxOff((name) => app.commandLine.hasSwitch(name), process.env)) {
      return {
        kind: "unavailable",
        reason: "no-sandbox",
        detail: "Electron runs with its sandbox off (--no-sandbox or ELECTRON_DISABLE_SANDBOX).",
      };
    }
    return undefined;
  };
  let analysisSession: Session | null = null;
  let activeSandbox: Sandbox | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let nextId = 0;
  let listening = false;

  const sandboxOf = (event: IpcMainEvent) =>
    activeSandbox && event.sender === activeSandbox.contents ? activeSandbox : null;

  const listen = () => {
    if (listening) return;
    listening = true;
    ipcMain.on(ANALYSIS_CHANNELS.done, (event, reply: unknown) => {
      const sandbox = sandboxOf(event);
      if (!sandbox || !isRecord(reply) || typeof reply.id !== "number") return;
      const { id } = reply;
      const answer = sandbox.replies.get(id);
      if (!answer) return;
      if (typeof reply.result === "string" && reply.result.length <= MAX_REPLY_CHARACTERS) {
        answer({ id, result: reply.result });
      } else {
        answer({ id, failure: typeof reply.failure === "string" ? reply.failure : "No result." });
      }
    });
    ipcMain.on(ANALYSIS_CHANNELS.started, (event, id: unknown) => {
      if (typeof id === "number") sandboxOf(event)?.starts.get(id)?.();
    });
  };

  /** Clears what the window's pages could keep: IndexedDB, the file system and the rest. */
  const clearStorage = () => analysisSession?.clearStorageData() ?? Promise.resolve();

  const open = (): Sandbox => {
    listen();
    analysisSession ??= prepareAnalysisSession(options);
    const window = new BaseWindow({ show: false, width: 320, height: 240 });
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, "../preload/analysis.js"),
        session: analysisSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        devTools: !app.isPackaged,
        backgroundThrottling: false,
        spellcheck: false,
        disableDialogs: true,
      },
    });
    window.contentView.addChildView(view);
    const contents = view.webContents;
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-redirect", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.on("will-frame-navigate", (event) => {
      if (!event.url.startsWith(`${ANALYSIS_ORIGIN}/`)) event.preventDefault();
    });

    let markGone: (reason: string) => void = () => {};
    const gone = new Promise<string>((resolve) => {
      markGone = resolve;
    });
    contents.on("render-process-gone", (_event, details) => markGone(details.reason));

    const started = performance.now();
    const sandbox: Sandbox = {
      window,
      contents,
      ready: Promise.resolve({ ok: false, message: "" }),
      readyDone: false,
      replies: new Map(),
      starts: new Map(),
      gone,
      pendingJob: null,
      end(reason) {
        markGone(reason);
        sandbox.pendingJob?.dispose();
        sandbox.pendingJob = null;
        if (!contents.isDestroyed()) contents.close();
        if (!window.isDestroyed()) window.destroy();
      },
    };
    let failLoad: (message: string) => void = () => {};
    let closedByUs = false;
    sandbox.ready = new Promise<AnalysisReady>((resolve) => {
      const finish = (state: AnalysisReady) => {
        ipcMain.off(ANALYSIS_CHANNELS.ready, onReady);
        resolve(state);
      };
      failLoad = (message) => finish({ ok: false, message });
      const onReady = (event: IpcMainEvent, state: unknown) => {
        if (event.sender !== contents) return;
        finish(
          isRecord(state) && state.ok === true
            ? { ok: true }
            : {
                ok: false,
                message: isRecord(state) ? String(state.message) : "Python couldn't start.",
              },
        );
      };
      ipcMain.on(ANALYSIS_CHANNELS.ready, onReady);
      void gone.then((reason) => {
        if (reason === "closed") closedByUs = true;
        failLoad(`The analysis window went (${reason}).`);
      });
      contents.once("did-fail-load", (_event, code, description) =>
        failLoad(`The analysis page didn't load (${code}): ${description}`),
      );
    }).then((state) => {
      if (state.ok) {
        sandbox.readyDone = true;
        log.info("analysis.started", { ms: Math.round(performance.now() - started) });
      } else if (!closedByUs) {
        log.error("analysis.startFailed", { message: state.message });
      }
      return state;
    });
    // A new window starts with nothing an earlier one left.
    void clearStorage()
      .then(() => contents.loadURL(`${ANALYSIS_ORIGIN}/analysis.html`))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        log.error("analysis.pageFailed", { message });
        failLoad(message);
      });

    return sandbox;
  };

  const closeWhenIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (activeSandbox?.pendingJob && !activeSandbox.pendingJob.settledOutcome()) return;
      coordinator.closeIfIdle();
    }, IDLE_MS);
  };

  const openHandle = (): AnalysisStartHandle<Sandbox> => {
    const sandbox = open();
    activeSandbox = sandbox;
    return {
      ready: sandbox.ready,
      get isReady() {
        return sandbox.readyDone;
      },
      value: sandbox,
      close(reason) {
        if (activeSandbox === sandbox) activeSandbox = null;
        sandbox.end(reason);
      },
    };
  };

  const coordinator = createAnalysisStartCoordinator<Sandbox>({
    start: openHandle,
    log,
    waitLimitMs: START_LIMIT_MS,
    stuckStartMs: ANALYSIS_STUCK_START_MS,
    onReady: () => closeWhenIdle(),
  });

  const memoryOf = (contents: WebContents): number | null => {
    if (contents.isDestroyed()) return null;
    const pid = contents.getOSProcessId();
    return app.getAppMetrics().find((each) => each.pid === pid)?.memory.workingSetSize ?? null;
  };

  const launchPending = (
    sandbox: Sandbox,
    handle: AnalysisStartHandle<Sandbox>,
    jobJson: string,
    limitMs: number,
  ): PendingAnalysisJob => {
    const request: AnalysisRequest = { id: ++nextId, job: jobJson };
    const pending = startPendingAnalysisJob({
      request,
      limitMs,
      stuckStartMs: ANALYSIS_STUCK_START_MS,
      memoryCheckMs: MEMORY_CHECK_MS,
      memoryLimitKb: MEMORY_LIMIT_KB,
      memoryOf: () => memoryOf(sandbox.contents),
      gone: sandbox.gone,
      registerStart: (id, onStart) => sandbox.starts.set(id, onStart),
      unregisterStart: (id) => sandbox.starts.delete(id),
      registerReply: (id, onReply) => sandbox.replies.set(id, onReply),
      unregisterReply: (id) => sandbox.replies.delete(id),
      send: (req) => sandbox.contents.send(ANALYSIS_CHANNELS.run, req),
      onBackgroundSettled: ({ outcome }) => {
        if (outcome.kind === "no-start") {
          log.error("analysis.noStart", { limitMs: ANALYSIS_STUCK_START_MS });
          if (sandbox.pendingJob === pending) sandbox.pendingJob = null;
          coordinator.replace(handle, false);
          return;
        }
        if (outcome.kind !== "reply" || !("result" in outcome.reply)) {
          if (sandbox.pendingJob === pending) sandbox.pendingJob = null;
          if (outcome.kind !== "gone" || outcome.reason !== "closed") {
            coordinator.replace(handle, true);
          }
        }
        closeWhenIdle();
      },
    });
    sandbox.pendingJob = pending;
    return pending;
  };

  const acquireSandbox = async (
    signal: AbortSignal,
    onPhase?: (phase: "starting" | "running") => void,
  ) => {
    const acquired = await coordinator.acquire(signal, () => onPhase?.("starting"));
    if (acquired.kind === "ready") return acquired;
    const end: AnalysisEnd =
      acquired.kind === "stopped"
        ? { kind: "stopped" }
        : acquired.kind === "still-starting"
          ? { kind: "unavailable", reason: "starting", detail: "Python is still starting." }
          : { kind: "unavailable", reason: "start", detail: acquired.message };
    return { kind: "result" as const, result: endedBefore(end) };
  };

  const runOne = async (
    job: AnalysisJob,
    signal: AbortSignal,
    onPhase?: (phase: "starting" | "running") => void,
  ): Promise<AnalysisResult> => {
    const problem = unavailable();
    if (problem) return endedBefore(problem);
    if (signal.aborted) return endedBefore({ kind: "stopped" });
    clearTimeout(idle);
    let lastPhase: "starting" | "running" | null = null;
    const emitPhase = onPhase
      ? (phase: "starting" | "running") => {
          if (phase === lastPhase) return;
          lastPhase = phase;
          onPhase(phase);
        }
      : undefined;
    const callStartedAt = performance.now();
    const first = await acquireSandbox(signal, emitPhase);
    if (first.kind === "result") return first.result;
    let { sandbox, handle } = first;
    const limitMs = job.timeLimitMs ?? ANALYSIS_TIME_LIMIT_MS;
    const jobJson = JSON.stringify({ code: job.code, inputs: job.inputs, limits: ANALYSIS_LIMITS });
    const remainingMs = () =>
      Math.max(0, START_LIMIT_MS - Math.round(performance.now() - callStartedAt));

    let pending: PendingAnalysisJob;
    let rejoining = false;
    const existing = sandbox.pendingJob;
    if (existing && existing.jobJson === jobJson && existing.limitMs === limitMs) {
      pending = existing;
      rejoining = true;
    } else {
      if (existing) {
        if (!existing.settledOutcome()) {
          const waitedPrev = await awaitPendingAnalysisJob(existing, {
            waitLimitMs: remainingMs(),
            signal,
            alreadyWaiting: true,
            onPhase: emitPhase,
            log,
          });
          if (waitedPrev.kind === "still-starting") return stillStartingAnalysisResult();
          if (waitedPrev.kind === "stopped") return endedBefore({ kind: "stopped" });
          if (waitedPrev.outcome.kind === "no-start") {
            log.error("analysis.noStart", { limitMs: ANALYSIS_STUCK_START_MS });
            coordinator.replace(handle, false);
          } else if (
            waitedPrev.outcome.kind !== "reply" ||
            !("result" in waitedPrev.outcome.reply)
          ) {
            coordinator.replace(
              handle,
              waitedPrev.outcome.kind !== "gone" || waitedPrev.outcome.reason !== "closed",
            );
          }
        }
        if (sandbox.pendingJob === existing) sandbox.pendingJob = null;
        if (signal.aborted) return endedBefore({ kind: "stopped" });
        await clearStorage();
        if (activeSandbox !== sandbox || sandbox.contents.isDestroyed()) {
          const next = await acquireSandbox(signal, emitPhase);
          if (next.kind === "result") return next.result;
          sandbox = next.sandbox;
          handle = next.handle;
        }
      }
      pending = launchPending(sandbox, handle, jobJson, limitMs);
    }

    const waited = await awaitPendingAnalysisJob(pending, {
      waitLimitMs: remainingMs(),
      signal,
      alreadyWaiting: rejoining,
      onPhase: emitPhase,
      log,
    });
    if (waited.kind === "still-starting") return stillStartingAnalysisResult();
    if (waited.kind === "stopped") {
      // A sent job (e.g. an infinite loop waiting on a spare worker) must not remain queued after
      // the caller explicitly stops it: clear it and start a clean replacement window (#4213).
      pending.abortExecution();
      if (sandbox.pendingJob === pending) sandbox.pendingJob = null;
      coordinator.replace(handle, true);
      return endedBefore({ kind: "stopped" });
    }
    if (sandbox.pendingJob === pending) sandbox.pendingJob = null;
    const { result, replace } = resolveAnalysisOutcome({
      outcome: waited.outcome,
      ms: waited.ms,
      limitMs,
      memoryKb: memoryOf(sandbox.contents),
      restartAboveKb: RESTART_ABOVE_KB,
      log,
    });
    if (replace !== "none") coordinator.replace(handle, replace === "restart");
    await clearStorage();
    closeWhenIdle();
    return result;
  };

  return {
    get languages() {
      return versions && !unavailable() ? [versions] : [];
    },
    get unavailable() {
      return unavailable();
    },
    run(job, signal, onPhase) {
      const result = queue.then(() => runOne(job, signal, onPhase));
      queue = result.catch(() => undefined);
      return result.catch((error: unknown) =>
        endedBefore({
          kind: "unavailable",
          reason: "start",
          detail: error instanceof Error ? error.message : String(error),
        }),
      );
    },
    close() {
      clearTimeout(idle);
      coordinator.close();
    },
  };
}
