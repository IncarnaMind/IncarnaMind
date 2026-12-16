/**
 * The hidden BrowserWindow that runs the Pyodide analysis sandbox (ADR-0023).
 *
 * Uses `BrowserWindow` with `paintWhenInitiallyHidden: true` rather than
 * `BaseWindow` + `WebContentsView`: on macOS, a hidden `BaseWindow` renderer is
 * demoted to `TASK_BACKGROUND_APPLICATION` (`PRI 4`, App Nap) even with
 * `webPreferences.backgroundThrottling: false`, stalling Python startup past
 * 120 s under CPU contention. A hidden `BrowserWindow` with
 * `paintWhenInitiallyHidden: true` stays at `TASK_FOREGROUND_APPLICATION`
 * (`PRI 20`, no App Nap) while remaining invisible, unfocusable and off the
 * taskbar.
 */
import { join } from "node:path";
import { BrowserWindow, type Session } from "electron";
import { ANALYSIS_ORIGIN } from "../shared/analysisWindow";

const analysisWindows = new WeakSet<BrowserWindow>();

/** Whether `window` is the hidden Pyodide analysis sandbox, not a User app window. */
export const isAnalysisWindow = (window: BrowserWindow): boolean => analysisWindows.has(window);

export function createAnalysisSandboxWindow(
  analysisSession: Session,
  isPackaged: boolean,
): BrowserWindow {
  const window = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    paintWhenInitiallyHidden: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: join(__dirname, "../preload/analysis.js"),
      session: analysisSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      devTools: !isPackaged,
      backgroundThrottling: false,
      spellcheck: false,
      disableDialogs: true,
    },
  });
  analysisWindows.add(window);
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-frame-navigate", (event) => {
    if (!event.url.startsWith(`${ANALYSIS_ORIGIN}/`)) event.preventDefault();
  });
  return window;
}
