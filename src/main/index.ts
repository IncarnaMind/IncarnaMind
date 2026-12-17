import { randomUUID } from "node:crypto";
import { existsSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  powerMonitor,
  protocol,
} from "electron";
import {
  type CallWatcher,
  type ChatModelFactory,
  type Core,
  createCore,
  resolveLanguage,
  type Settings,
  type TaskKind,
} from "../core";
import type { CallWatchProblem, SandboxProblem } from "../core/api";
import { DataFromNewerVersionError } from "../core/errors";
import type { Language } from "../core/language";
import { defaultOllamaUrl } from "../core/providers/kinds";
import { installedOllamaModels } from "../core/providers/ollama";
import { APP_LINK_SCHEME, appLinkIn } from "../shared/appLinks";
import { EVENT_CHANNEL, FILES_CHANNELS, SERVED_CHANNEL } from "../shared/bridge";
import { translate } from "../shared/i18n";
import { ANALYSIS_SCHEME_PRIVILEGES } from "./analysis";
import { crashReloads, logAppEnd, unexpectedEnds } from "./appEnd";
import {
  followAppearance,
  shownTheme,
  startAppearance,
  themeWindow,
  windowColour,
} from "./appearance";
import { watchAppFocus } from "./appFocus";
import { showDevelopmentDockIcon, windowIcon } from "./appIcon";
import { createAppLinkInbox } from "./appLinkInbox";
import { closingLastWindowQuits, keptRunning, startsWithoutWindow } from "./background";
import { serveBackground } from "./backgroundHost";
import { createFakeCallWatcher, type FakeCalls } from "./calls/fakeWatcher";
import { callWatcherPath } from "./calls/helper";
import { createCallWatcher } from "./calls/watcher";
import { serveCanvasAsks } from "./canvasAsks";
import { allowCanvases, CANVAS_SCHEME_PRIVILEGES, serveCanvases } from "./canvases";
import { DOCUMENT_SCHEME_PRIVILEGES, serveDocumentFiles } from "./documentProtocol";
import { CHECK_ENGINES_SWITCH, engineCheckDataFolder, runEngineCheck } from "./engineCheck";
import { serveFileActions } from "./files";
import { notifyAnotherCopyInDev } from "./instanceNotice";
import {
  failUpdate,
  prepareUpdate,
  type UpdateHandoff,
  updateAccess,
  updateRecoveryId,
} from "./instanceUpdate";
import { handle, serveCoreMethods } from "./ipc";
import { startLogging } from "./logging";
import {
  createFileLoginItem,
  createSystemLoginItem,
  openedAtLogin,
  usesSystemLoginItems,
} from "./loginItem";
import { servePermissionGuide } from "./meetings/guide";
import { serveMeetingPanel } from "./meetings/panel";
import { watchSummaryClosing } from "./meetings/summaryClosing";
import { forgetMenuWindow, installAppMenu, setFocusedMenuWindow } from "./menu";
import { serveNoteTurnStream } from "./noteTurnStream";
import { createSystemNotifications } from "./notifications";
import { createOpenNoteEditor } from "./openNoteEditor";
import { whenPageLoaded } from "./pageLoaded";
import {
  chooseExecutor,
  createElectronAdapters,
  homeFolder,
  refreshLoginShellEnvironments,
  systemBrowser,
} from "./platform";
import { createQuitWait } from "./quitWait";
import { acquireInstance } from "./singleInstance";
import {
  exitAfterFailedUpdate,
  relaunchOptions,
  reopenAfterQuit,
  restartAfterFailedUpdate,
  startAgainIfStalled,
} from "./startDuringQuit";
import {
  DOWNLOAD_BUTTON,
  RELAUNCH_BUTTON,
  RELEASES_PAGE,
  startupDialog,
  startupProblem,
  updateStartupDialog,
} from "./startupError";
import { DatabaseHeldError, migrateOffThread } from "./storageStart";
import { showMessageBox } from "./systemDialogs";
import { withTestAssistantPanel } from "./testAssistantPanel";
import { applyNoFocusPolicy, isNoFocusTest } from "./testFocus";
import { realHomeProblem } from "./testHome";
import { reportFullScreen, titleBarOptions } from "./titleBar";
import { guardQuit } from "./unsavedChanges";
import { serveUpdateOffers, testUpdateSetup } from "./updateOffer";
import { canReopenAfterUpdate, registerUpdateCheck, startAutoUpdates } from "./updater";
import { holdQuitForWatchWorker } from "./watchQuit";
import { isAppWindow, isListeningWindow } from "./windowRoles";
import { showPreparedWindow } from "./windowShow";
import {
  cascadeWindowPlace,
  createWindowStore,
  openSavedWindows,
  savedWindows,
  type WindowPlace,
} from "./windowState";

// A test build refuses the real home folder before anything is written. It says why on stderr and
// exits: a dialog would leave the smoke test waiting.
if (import.meta.env.MODE === "test") {
  const problem = realHomeProblem(homeFolder());
  if (problem) {
    writeSync(2, `${problem}\n`);
    process.exit(1);
  }
}

/** Where the engine check (./engineCheck) writes its report: given, the app does nothing else. */
const engineCheckReport = app.commandLine.getSwitchValue(CHECK_ENGINES_SWITCH);

// Points the app at another data folder: the smoke test uses a temporary one, and the engine check
// one of its own. Set before anything reads `userData`, so Chromium's own data moves there too.
// An empty INCARNAMIND_DATA_DIR names no folder, so the app starts on its own.
const dataDirOverride =
  process.env.INCARNAMIND_DATA_DIR || (engineCheckReport ? engineCheckDataFolder() : undefined);
if (dataDirOverride !== undefined) app.setPath("userData", resolve(dataDirOverride));

// The log in the data folder's `logs/`, from the start, so it has what goes wrong at startup too.
const logger = startLogging(app.getPath("userData"));
const appEnd = logAppEnd(app, logger);

/** Whether IncarnaMind keeps running with its window closed (#189), as the last run left it until the core says. */
let keepsRunning: () => boolean = (() => {
  const kept = keptRunning(app.getPath("userData"));
  return () => kept;
})();
const systemLoginItems = usesSystemLoginItems({
  packaged: app.isPackaged,
  testBuild: import.meta.env.MODE === "test",
  otherDataFolder: dataDirOverride !== undefined,
});
// Opened at login while it keeps running in the background, it starts with only its tray icon.
const startedWithoutWindow = startsWithoutWindow(
  openedAtLogin(process.platform, process.argv, systemLoginItems ? app : null),
  keepsRunning(),
);

const reportLock = (what: string, error: unknown) => logger.exception(what, error);
const systemLanguage = () => resolveLanguage("system", app.getPreferredSystemLanguages());
delete process.env.APPIMAGE_SILENT_INSTALL;
const instance = acquireInstance(
  app.getPath("userData"),
  { args: process.argv, cwd: process.cwd() },
  reportLock,
  { currentVersion: app.getVersion(), recoveryId: updateRecoveryId(process.argv) },
);
const ownsDataFolder = instance.kind === "owner";
const lastRun = instance.kind === "owner" ? instance.owner.lastRunEnd : null;
if (lastRun?.kind === "app") {
  logger.warn("app.lastRunEndedUnexpectedly", { pid: lastRun.pid, startedAt: lastRun.startedAt });
} else if (lastRun) {
  logger.warn("app.lastRunEndedBySystem", {
    pid: lastRun.pid,
    startedAt: lastRun.startedAt,
    unsaved: lastRun.unsaved,
  });
}
const endsToTell = unexpectedEnds(
  lastRun &&
    (lastRun.kind === "app"
      ? { kind: "app" }
      : { kind: "session", unsaved: lastRun.unsaved, minds: lastRun.minds }),
);
if (instance.kind === "update") {
  app.whenReady().then(async () => {
    try {
      await showUpdateProblem(systemLanguage(), instance.currentVersion, instance.targetVersion);
    } catch (error) {
      logger.exception("app.updateProblemFailed", error);
    } finally {
      app.exit(0);
    }
  });
} else if (instance.kind === "busy") {
  logger.error("app.dataFolderBusy", { folder: app.getPath("userData") });
  // Before `ready`, Linux writes an error box to stderr and shows nothing (#1493).
  app.whenReady().then(() => {
    const { title, detail } = startupProblem(
      systemLanguage(),
      instance.phase === "quitting" ||
        instance.phase === "starting" ||
        instance.phase === "installing"
        ? instance.phase
        : "busy",
    );
    try {
      dialog.showErrorBox(title, detail);
    } finally {
      app.exit(0);
    }
  });
} else if (!ownsDataFolder) {
  logger.info("app.anotherCopyRunning");
  notifyAnotherCopyInDev(app.getPath("userData"), app.isPackaged, reportLock);
  // Not `quit`: its `app.quit` line in the log would read as the running copy's.
  app.exit(0);
}
if (instance.kind === "owner") {
  // Only the data owner creates a native singleton; contenders cannot later unlink its files (#1448).
  app.requestSingleInstanceLock();
  // Windows' installer registers no scheme, so the app does, for its user only (ADR-0033).
  if (app.isPackaged && process.platform === "win32")
    app.setAsDefaultProtocolClient(APP_LINK_SCHEME);
  app.on("quit", () => instance.owner.quitting());
  startAgainIfStalled(
    app,
    () => {
      const { title, detail } = startupProblem(systemLanguage(), "stalled");
      dialog.showErrorBox(title, detail);
    },
    logger,
    instance.owner.previousOwner,
  );
}
const startWaitsForQuit = reopenAfterQuit(app, canReopenAfterUpdate, logger);

if (engineCheckReport && ownsDataFolder) {
  app.whenReady().then(() => {
    app.dock?.hide();
    return runEngineCheck(engineCheckReport, logger);
  });
}

// Whether Skill scripts run in the OS sandbox, found out while Electron starts.
const scriptSandbox: ReturnType<typeof chooseExecutor> = ownsDataFolder
  ? chooseExecutor(logger).then((found) => ({ ...found, ...testSandboxProblem() }))
  : Promise.resolve({});

/**
 * Test-only: the Linux sandbox's Problem a smoke test shows in Settings on any system, as JSON
 * (`SandboxProblem`). Only a test build (`electron-vite build --mode test`) honours it.
 */
function testSandboxProblem(): { problem?: SandboxProblem } {
  const given =
    import.meta.env.MODE === "test" ? process.env.INCARNAMIND_TEST_SANDBOX_PROBLEM : undefined;
  return given ? { problem: JSON.parse(given) as SandboxProblem } : {};
}

/** Test-only: the memory a Canvas may use before it is stopped, lowered so a smoke test sees it. */
function testCanvasMemory(): { memoryLimitMb?: number } {
  const given =
    import.meta.env.MODE === "test" ? Number(process.env.INCARNAMIND_TEST_CANVAS_MEMORY_MB) : NaN;
  return Number.isFinite(given) && given > 0 ? { memoryLimitMb: given } : {};
}

/** Set by electron-vite in development; absent in a built app. */
const rendererUrl = process.env.ELECTRON_RENDERER_URL;

/** Test-only launch flag: lets the smoke tests drive UI directly, e.g. open the Document viewer at a page. */
const testHooks = process.env.INCARNAMIND_TEST_HOOKS === "1";

/** Test-only launch flag: keeps local test windows from activating the app or taking focus. */
const testNoFocus = isNoFocusTest();
applyNoFocusPolicy(app, testNoFocus);

// The smoke tests sample painted frames to check that nothing moves. Chromium stops painting a
// window it takes for hidden or covered, which a busy CI runner's windows often are, so a check saw
// no frames at all while the page was right.
if (testHooks || testNoFocus) {
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-background-timer-throttling");
}

// On a Mac, the GPU compiles a shader the first time the window draws each new kind of thing,
// and the window waits for it: about 300 ms on a new Mind's first open, up to 2 s on a slower
// Mac. Text and shapes drawn on the CPU need almost none; the GPU still puts the layers together
// (#3723).
if (process.platform === "darwin") app.commandLine.appendSwitch("disable-gpu-rasterization");

// Electron takes every privileged scheme in one call: a second would replace the first.
protocol.registerSchemesAsPrivileged([
  DOCUMENT_SCHEME_PRIVILEGES,
  ANALYSIS_SCHEME_PRIVILEGES,
  CANVAS_SCHEME_PRIVILEGES,
]);

/**
 * The scripted chat model the smoke tests answer Questions with. Only a test
 * build (`electron-vite build --mode test`) has it: in any other build this
 * condition is false at build time, so the model isn't bundled at all.
 */
async function testChatModel(): Promise<ChatModelFactory | undefined> {
  if (import.meta.env.MODE === "test" && process.env.INCARNAMIND_FAKE_CHAT === "1") {
    const { createFakeChatModel } = await import("./fakeChatModel");
    return createFakeChatModel;
  }
  return undefined;
}

/**
 * The smoke tests' scripted Task, which asks for approval and writes files
 * (see ./scriptedTask). Only a test build has it, as it has the scripted chat
 * model; a test starts it through `globalThis.incarnamindScriptedTask`.
 */
async function testTaskKinds(): Promise<TaskKind[]> {
  if (import.meta.env.MODE === "test" && process.env.INCARNAMIND_TEST_TASKS === "1") {
    const { scriptedTask } = await import("./scriptedTask");
    return [scriptedTask];
  }
  return [];
}

/**
 * Which call apps use the microphone, for the offers to take notes (#208). A test build watches
 * nothing real: a smoke test that asks for it (INCARNAMIND_TEST_CALLS=1) drives a fake, as
 * `globalThis.incarnamindFakeCalls`, which INCARNAMIND_TEST_CALLS_PROBLEM makes a watcher that
 * can't notice calls here.
 */
function callWatching(): { callWatcher?: CallWatcher } {
  if (import.meta.env.MODE === "test") {
    if (process.env.INCARNAMIND_TEST_CALLS !== "1") return {};
    const given = process.env.INCARNAMIND_TEST_CALLS_PROBLEM;
    const problem: CallWatchProblem | undefined =
      given === "no-pactl" || given === "not-on-windows" || given === "unavailable"
        ? given
        : undefined;
    const fake = {
      ...createFakeCallWatcher(),
      endRecordingOnRelease: process.platform !== "win32",
      ...(problem && { problem }),
    };
    (globalThis as { incarnamindFakeCalls?: FakeCalls }).incarnamindFakeCalls = fake;
    return { callWatcher: fake };
  }
  const program = callWatcherPath();
  return {
    callWatcher: createCallWatcher({
      log: logger,
      platform: process.platform,
      own: {
        pids: () => new Set(app.getAppMetrics().map((each) => each.pid)),
        bundles: ["com.incarnamind.app", "com.github.electron"],
      },
      helper: program && existsSync(program) ? program : null,
    }),
  };
}

let core: Core | undefined;
const quitWait = createQuitWait(() => core ?? null, logger);

app.on("browser-window-created", (_event, created) => {
  const contentsId = created.webContents.id;
  created.on("closed", () => core?.windowGone(contentsId));
  created.webContents.on("render-process-gone", () => core?.windowGone(contentsId));
  // Once the new page is in, never as one starts: will-navigate below cancels a link the page
  // follows only after it started (#3947).
  created.webContents.on("did-navigate", () => core?.windowReloaded(contentsId));
  // A reload that ends on an error page sends did-fail-load, not did-navigate; -3 (ERR_ABORTED) is
  // one cancelled, as will-navigate cancels a link.
  created.webContents.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
    if (mainFrame && code !== -3) core?.windowReloaded(contentsId);
  });
});
let startupComplete = false;
let instanceReady = false;
let closingForUpdate = false;
let onReadyToUse: (() => Promise<void>) | undefined;
const shownWindows = new WeakSet<BrowserWindow>();
const served = Promise.withResolvers<void>();
handle(SERVED_CHANNEL, () => served.promise);

const DEFAULT_WINDOW_SIZE = { width: 1280, height: 800 };
const MIN_WINDOW_SIZE = { width: 900, height: 560 };

const windowStore = createWindowStore(app.getPath("userData"));
const mruWindows: BrowserWindow[] = [];
const windowIds = new WeakMap<BrowserWindow, string>();

function rememberMru(window: BrowserWindow): void {
  const index = mruWindows.indexOf(window);
  if (index !== -1) mruWindows.splice(index, 1);
  if (!window.isDestroyed()) mruWindows.unshift(window);
}

function appendMru(window: BrowserWindow): void {
  if (!window.isDestroyed() && !mruWindows.includes(window)) mruWindows.push(window);
}

function forgetMru(window: BrowserWindow): void {
  const index = mruWindows.indexOf(window);
  if (index !== -1) mruWindows.splice(index, 1);
}

const windowIdOf = (window: BrowserWindow): string => windowIds.get(window) ?? "main";

/** The app's windows in MRU order (window used last first): never capture, panel or guide windows (#3937). */
const appWindows = () => {
  const all = BrowserWindow.getAllWindows().filter(isAppWindow);
  const ordered = mruWindows.filter((window) => !window.isDestroyed() && all.includes(window));
  for (const window of all) {
    if (!ordered.includes(window)) ordered.push(window);
  }
  return ordered;
};

/** The windows that hear the core's events: the app's, and the floating panel during a call. */
const listeningWindows = () => BrowserWindow.getAllWindows().filter(isListeningWindow);

/** Reopens every window kept in `window.json` (the last-closed window, or every window after open-at-login; #3937). */
function reopenSavedWindows(): BrowserWindow {
  const appWasActive = process.platform === "darwin" && app.isActive();
  return openSavedWindows(
    app.getPath("userData"),
    DEFAULT_WINDOW_SIZE,
    MIN_WINDOW_SIZE,
    (place, { save, focus }) => createWindow({ id: place.id, place, save, focus, appWasActive }),
  );
}

/** Opens a fresh window on Home, cascaded from the front window so they never stack exactly (#3937). */
function openNewWindow(): BrowserWindow | null {
  if (closingForUpdate || !core) return null;
  const appWasActive = process.platform === "darwin" && app.isActive();
  const place = cascadeWindowPlace(appWindows()[0] ?? null, DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE);
  return createWindow({ id: randomUUID(), place, focus: true, appWasActive });
}

function showFront(): BrowserWindow | null {
  if (closingForUpdate) return null;
  const [front] = appWindows();
  if (!front) {
    // Before the core is there, the start in progress makes the first window itself.
    return core ? reopenSavedWindows() : null;
  }
  if (front.isMinimized()) front.restore();
  if (testNoFocus) {
    front.showInactive();
    rememberMru(front);
    return front;
  }
  front.show();
  front.focus();
  rememberMru(front);
  app.focus({ steal: true });
  return front;
}

/** Shows the window and sends its page a message once the page is there: a new window's loads first. */
function showFrontAndSend(channel: string, ...message: unknown[]): void {
  const window = showFront();
  if (!window) return;
  whenPageLoaded(window.webContents, () => {
    if (!window.isDestroyed()) window.webContents.send(channel, ...message);
  });
}

// An app link the system hands over (ADR-0033) goes to the core, which shows its item or keeps it
// for the first window: macOS sends it as an event, Windows and Linux start the app again with it.
const appLinks = createAppLinkInbox({
  show: (link) => void core?.showLinked(link),
  front: () => void showFront(),
});
app.on("open-url", (event, url) => {
  event.preventDefault();
  appLinks.arrived(url);
});
const startedWith = appLinkIn(process.argv);
if (startedWith) appLinks.arrived(startedWith);

const secondLaunch = (args: readonly string[] = []) => {
  if (closingForUpdate) return false;
  const waits = startWaitsForQuit();
  logger.info("app.secondLaunch", { quitting: waits });
  const link = appLinkIn(args);
  if (!waits) {
    if (link) appLinks.arrived(link);
    else showFront();
  }
  return !waits;
};
app.on("second-instance", (_event, argv) => secondLaunch(argv));

function finishStartup(): void {
  if (
    !startupComplete ||
    instanceReady ||
    closingForUpdate ||
    (!startedWithoutWindow && !appWindows().some((window) => shownWindows.has(window)))
  )
    return;
  instanceReady = true;
  if (instance.kind === "owner") instance.owner.ready((start) => secondLaunch(start.args));
  appLinks.windowUp();
  // Once the window has been shown: the keyword index an older version built is rewritten
  // off this thread (#2042), and the text fingerprints it didn't keep are filled in (#2216).
  setImmediate(() => {
    core?.upgradeKeywordIndex();
    void core?.fillTextFingerprints();
  });
  void onReadyToUse?.().catch((error: unknown) =>
    logger.exception("app.updateStartupFailed", error),
  );
}

function isFromOurRenderer(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  return rendererUrl ? url.startsWith(rendererUrl) : url.startsWith("file://");
}

/**
 * Serves the core's public interface to the renderer: one IPC channel per method,
 * and every core event pushed to every window on one event channel.
 */
function exposeCore(core: Core): void {
  serveCoreMethods(core, isFromOurRenderer);
  const tellNoteTurn = serveNoteTurnStream(isFromOurRenderer);
  core.on("agents.noteTurn", (turn) => tellNoteTurn(listeningWindows(), turn));
  core.onAnyEvent((name, payload) => {
    if (name === "agents.noteTurn") return;
    // An outside agent asked to show a Citation (#351), or made something or opened a link (#3534):
    // route only to the window used last (or reopen the last layout window if none is open, #3937).
    if (name === "agents.citationShown" || name === "agents.opened") {
      const brings =
        name === "agents.citationShown" ||
        (payload !== null && "front" in payload && payload.front);
      if (closingForUpdate) return;
      const [target] = appWindows();
      if (!target) {
        const window = reopenSavedWindows();
        window.webContents.once("did-finish-load", () => {
          if (!window.isDestroyed()) window.webContents.send(EVENT_CHANNEL, name, payload);
        });
        return;
      }
      if (!target.isDestroyed()) {
        whenPageLoaded(target.webContents, () => {
          if (!target.isDestroyed()) target.webContents.send(EVENT_CHANNEL, name, payload);
        });
      }
      if (brings) showFront();
      return;
    }
    for (const window of listeningWindows()) {
      if (!window.isDestroyed()) window.webContents.send(EVENT_CHANNEL, name, payload);
    }
  });
}

/**
 * The app's window whose page crashed loads it again and says so (#2309): left alone, it stays
 * blank. One that crashes too soon or too often (`crashReloads`) is left and logged.
 */
function reopenAfterCrash(window: BrowserWindow): void {
  const contents = window.webContents;
  const reloads = crashReloads();
  contents.on("did-finish-load", () => reloads.loaded());
  contents.on("render-process-gone", (_event, { reason }) => {
    if (reason === "clean-exit" || window.isDestroyed()) return;
    if (!reloads.crashed()) {
      logger.error("window.notReopened", { reason });
      return;
    }
    endsToTell.pageEnded(contents.id);
    logger.info("window.reopened", { reason });
    contents.reload();
  });
}

function createWindow(options?: {
  id?: string;
  place?: WindowPlace;
  focus?: boolean;
  save?: boolean;
  appWasActive?: boolean;
}): BrowserWindow {
  const id = options?.id ?? "main";
  const place = options?.place ??
    savedWindows(app.getPath("userData"), DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE)[0] ?? {
      ...DEFAULT_WINDOW_SIZE,
      maximized: false,
    };
  const window = new BrowserWindow({
    ...(place.x !== undefined && place.y !== undefined ? { x: place.x, y: place.y } : {}),
    width: place.width,
    height: place.height,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    title: "IncarnaMind",
    // The frame (DESIGN.md), as the approved canvas has it: the sidebar's colour, which the
    // first paint shows at the top left, under macOS's traffic lights.
    backgroundColor: windowColour("frame"),
    // No title row of the system's: its window buttons sit in the app's top band.
    ...titleBarOptions(process.platform, shownTheme()),
    ...windowIcon(),
    // A test build's window takes the size a smoke test sets: macOS keeps a window no taller
    // than the screen otherwise, and CI's Mac has a small one.
    ...(import.meta.env.MODE === "test" && { enableLargerThanScreen: true }),
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // A Canvas is drawn in one, and only as `allowCanvases` lets it (#3406).
      webviewTag: true,
    },
  });
  const shouldFocus = options?.focus !== false;
  windowIds.set(window, id);
  if (shouldFocus) rememberMru(window);
  else appendMru(window);
  const contentsId = window.webContents.id;
  allowCanvases(window, () => core, logger);
  const onFocused = () => {
    rememberMru(window);
    setFocusedMenuWindow(window);
  };
  window.on("focus", onFocused);
  window.once("ready-to-show", () => {
    if (closingForUpdate) return;
    showPreparedWindow(window, {
      maximized: place.maximized,
      focus: shouldFocus,
      stealAppFocus: options?.focus === true,
      lostAppFocus: options?.focus === true && options.appWasActive === true && !app.isActive(),
      noFocus: testNoFocus,
      onFocused,
      stealFocus: () => app.focus({ steal: true }),
    });
    shownWindows.add(window);
    finishStartup();
  });
  windowStore.track(
    id,
    window,
    place,
    ({ keptLayout }) => {
      if (!keptLayout) core?.dropLayout(id);
    },
    ...(options?.save !== undefined ? [{ save: options.save }] : []),
  );
  themeWindow(window, "frame");
  reportFullScreen(window);
  // A Meeting's hidden capture window doesn't keep the app running once its last window
  // closes, where closing the last window quits (Windows, Linux, unless IncarnaMind keeps running
  // in the tray): quitting saves the recording.
  window.on("closed", () => {
    forgetMru(window);
    forgetMenuWindow(contentsId);
    if (closingLastWindowQuits(process.platform, keepsRunning()) && appWindows().length === 0)
      appEnd.quit("lastWindow");
  });
  watchSummaryClosing(window, async () => (await core?.getSettings())?.language ?? "en");
  reopenAfterCrash(window);
  appEnd.watchSessionEnd(window, {
    store: () => {
      windowStore.markQuitting();
      return core?.sessionEnding() ?? { count: 0, minds: [] };
    },
    record: (unsaved) => {
      if (instance.kind !== "owner") return;
      if (unsaved.count > 0) instance.owner.sessionEnded(unsaved);
      else instance.owner.quitting();
    },
  });

  // Links open in the User's browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    systemBrowser.open(url).catch(() => undefined);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => {
    if (event.url !== window.webContents.getURL()) event.preventDefault();
  });

  // The window's name: the core keeps each window's tabs, groups and sidebar under it.
  const query = withTestAssistantPanel({ window: id, ...(testHooks && { testHooks: "1" }) });
  if (rendererUrl) {
    const url = new URL(rendererUrl);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    void window.loadURL(url.href);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"), { query });
  }
  return window;
}

/** Settles once the window has painted its page, or once it never can. */
function firstPaint(window: BrowserWindow): Promise<void> {
  return new Promise((resolve) => {
    window.once("ready-to-show", () => resolve());
    window.once("closed", () => resolve());
    window.webContents.once("render-process-gone", () => resolve());
  });
}

/**
 * The application menu, in the interface language, and again whenever it
 * changes. Reload and the developer tools only outside a packaged app.
 */
function installMenuInLanguage(core: Core): void {
  const developer = !app.isPackaged;
  let shown: Language | null = null;
  const install = (language: Language) => {
    if (language === shown) return;
    shown = language;
    installAppMenu(language, {
      developer,
      windows: appWindows,
      newWindow: () => void openNewWindow(),
      openSettings: () => showFrontAndSend(FILES_CHANNELS.menuCommand, "settings.open"),
      quit: appEnd.quit,
    });
  };
  install(resolveLanguage("system", app.getPreferredSystemLanguages()));
  core.getSettings().then(
    (settings) => install(settings.language),
    () => undefined,
  );
  core.onAnyEvent((name, payload) => {
    if (name === "settings.changed") install((payload as Settings).language);
  });
}

async function showStartupError(error: unknown): Promise<void> {
  logger.exception("app.startFailed", error);
  const language = resolveLanguage("system", app.getPreferredSystemLanguages());
  const options = startupDialog(error, language);
  const { response } = await dialog.showMessageBox({ type: "error", ...options });
  if (error instanceof DataFromNewerVersionError) {
    if (response === DOWNLOAD_BUTTON) {
      await systemBrowser.open(RELEASES_PAGE).catch((openError: unknown) => {
        logger.exception("app.startFailed", openError);
      });
    }
    return;
  }
  if (response === RELAUNCH_BUTTON) {
    app.releaseSingleInstanceLock();
    app.relaunch(relaunchOptions());
  }
}

async function showUpdateProblem(
  language: Language,
  currentVersion?: string,
  targetVersion?: string,
): Promise<void> {
  const options = updateStartupDialog(language, currentVersion, targetVersion);
  const { response } = await dialog.showMessageBox({ type: "error", ...options });
  if (response === DOWNLOAD_BUTTON) {
    await systemBrowser.open(RELEASES_PAGE).catch((error: unknown) => {
      logger.exception("app.updateDownloadFailed", error);
    });
  }
}

app.whenReady().then(async () => {
  if (!ownsDataFolder || engineCheckReport) return;
  if (instance.kind === "owner") instance.owner.starting();
  applyNoFocusPolicy(app, testNoFocus);
  if (!testNoFocus) showDevelopmentDockIcon();
  const createChatModel = await testChatModel();
  const taskKinds = await testTaskKinds();
  const { executor, problem: sandboxProblem } = await scriptSandbox;
  if (instance.kind === "owner") instance.owner.starting();
  // A page's frame takes the scheme handlers there are when it loads, so this one is in place
  // before the window, and answers once the core has started.
  const started = Promise.withResolvers<Core>();
  serveDocumentFiles(started.promise, rendererUrl ? new URL(rendererUrl).origin : null);
  const storage = migrateOffThread(app.getPath("userData"), logger, () => {
    if (instance.kind === "owner") instance.owner.starting();
  }).then(
    () => undefined,
    (error: unknown) => {
      logger.exception("storage.migrateOffThreadFailed", error);
      return error instanceof DatabaseHeldError ? error : undefined;
    },
  );
  startAppearance(app.getPath("userData"));
  if (startedWithoutWindow) {
    logger.info("app.startup.openedAtLoginWithoutWindow");
  } else {
    const toRestore = savedWindows(app.getPath("userData"), DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE);
    const [firstSaved, ...restSaved] = toRestore;
    const first = createWindow({
      id: firstSaved?.id ?? "main",
      ...(firstSaved && { place: firstSaved }),
      save: restSaved.length === 0,
    });
    logger.info("app.startup.windowReturned");
    // The core's start holds this thread, for seconds on a slow disk, and the page can neither
    // load nor show while it does (#2104): the window shows its frame first, and the page's calls
    // wait until everything is served.
    await firstPaint(first);
    logger.info("app.startup.windowPainted");
    restSaved.forEach((saved, index) => {
      createWindow({
        id: saved.id,
        place: saved,
        save: index === restSaved.length - 1,
        focus: false,
      });
    });
  }
  const held = await storage;
  try {
    if (held) throw held;
    const adapters = await createElectronAdapters(logger, {
      dataDirIsDefault: dataDirOverride === undefined,
    });
    logger.info("app.startup.adaptersReady");
    const openNoteEditor = createOpenNoteEditor({
      windows: appWindows,
      trusted: isFromOurRenderer,
      log: logger,
    });
    core = createCore({
      ...adapters,
      agents: { ...adapters.agents, openNoteEditor },
      notifications: createSystemNotifications(appWindows, windowIdOf, { noFocus: testNoFocus }),
      ...callWatching(),
      loginItem: systemLoginItems
        ? createSystemLoginItem({
            platform: process.platform,
            app,
            program: process.env.APPIMAGE ?? process.execPath,
            configHome: process.env.XDG_CONFIG_HOME || join(homeFolder(), ".config"),
            openUrl: (url) => systemBrowser.open(url),
            log: logger,
          })
        : createFileLoginItem(app.getPath("userData")),
      ...(executor && { executor }),
      ...(sandboxProblem && { sandboxProblem }),
      ...(createChatModel && { createChatModel }),
      // A smoke test never reaches an Ollama that happens to run on the computer: only a
      // stand-in it starts at another address.
      ...(testHooks && {
        localModels: (baseUrl: string) =>
          baseUrl === defaultOllamaUrl() ? Promise.resolve([]) : installedOllamaModels(baseUrl),
      }),
      ...(taskKinds.length > 0 && { taskKinds }),
    });
    logger.info("app.startup.coreReady");
    appLinks.coreUp();
  } catch (error) {
    for (const window of BrowserWindow.getAllWindows()) window.hide();
    await showStartupError(error);
    appEnd.quit("startFailed");
    return;
  }
  started.resolve(core);
  exposeCore(core);
  await serveCanvases(core, { log: logger, trusted: isFromOurRenderer, ...testCanvasMemory() });
  serveCanvasAsks(core, { log: logger, trusted: isFromOurRenderer });
  followAppearance(core, app.getPath("userData"), logger);
  const settleQuit = guardQuit(
    core,
    () => BrowserWindow.getFocusedWindow() ?? appWindows()[0] ?? null,
    () => appEnd.quit("unsavedChoice"),
  );
  app.on("before-quit", (event) => {
    if (!event.defaultPrevented) windowStore.markQuitting();
    if (instance.kind === "owner") instance.owner.quitting(event.defaultPrevented);
  });
  if (taskKinds.length > 0) {
    const started = core;
    (globalThis as { incarnamindScriptedTask?: unknown }).incarnamindScriptedTask = {
      start: (mindId: string, input: unknown) => started.startTask("scripted", mindId, input).id,
    };
  }
  registerUpdateCheck(core);
  const offers = serveUpdateOffers({ core, appWindows, trusted: isFromOurRenderer, log: logger });
  serveFileActions(core, {
    dataDir: app.getPath("userData"),
    trusted: isFromOurRenderer,
    logger,
    takeUnexpectedEnd: endsToTell.take,
    openNewWindow: () => void openNewWindow(),
  });
  serveMeetingPanel(core, {
    rendererUrl,
    appWindows,
    trusted: isFromOurRenderer,
    mac: process.platform === "darwin",
    log: logger,
    testHooks,
    noFocus: testNoFocus,
  });
  let restartingForPermission = false;
  const restartForPermission = () => {
    if (restartingForPermission) return;
    restartingForPermission = true;
    void settleQuit()
      .then((ok) => {
        if (!ok) {
          restartingForPermission = false;
          return;
        }
        app.relaunch(relaunchOptions());
        appEnd.quit("permissionRestart");
      })
      .catch((error: unknown) => {
        restartingForPermission = false;
        logger.exception("app.permissionRestartFailed", error);
      });
  };
  servePermissionGuide({
    rendererUrl,
    appWindows,
    trusted: isFromOurRenderer,
    restart: restartForPermission,
    testHooks,
  });
  const background = serveBackground({
    core,
    dataDir: app.getPath("userData"),
    log: logger,
    showWindow: () => void showFront(),
    showMeeting: (mindId) => showFrontAndSend(EVENT_CHANNEL, "meetings.notesShown", { mindId }),
    showSettings: () => showFrontAndSend(FILES_CHANNELS.menuCommand, "settings.open"),
    showOffer: () => showFrontAndSend(EVENT_CHANNEL, "meetings.offerShown", null),
    showOfferLinkFailure: () => showFrontAndSend(EVENT_CHANNEL, "meetings.offerLinkFailed", null),
    keepRunning: keepsRunning(),
    quit: () => appEnd.quit("tray"),
    testHooks,
  });
  keepsRunning = background.keepsRunning;
  installMenuInLanguage(core);
  // Only a packaged app checks for updates; the smoke tests must never reach GitHub, and a test
  // build's stubbed updater stands in for it.
  const startedCore = core;
  onReadyToUse = async () => {
    if (testHooks && !process.env.INCARNAMIND_TEST_UPDATE) return;
    if (instance.kind === "owner" && instance.owner.pendingUpdate) {
      const { language } = await startedCore.getSettings();
      await showMessageBox(BrowserWindow.getFocusedWindow() ?? appWindows()[0] ?? null, {
        type: "info",
        message: translate(language, "update.pending.detail"),
        buttons: [translate(language, "update.pending.dismiss")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
    }
    let handoff: UpdateHandoff | undefined;
    const updates = startAutoUpdates(
      startedCore,
      async () => {
        if (!(await settleQuit())) return false;
        await quitWait.beforeOwnExit();
        return true;
      },
      (error, language, reopens) => {
        closingForUpdate = true;
        windowStore.markQuitting();
        logger.exception("app.updateInstallFailed", error);
        let recoveryId: string | undefined;
        try {
          if (handoff) {
            if (!failUpdate(app.getPath("userData"), handoff.id))
              throw new Error("The failed install no longer owns its update handoff.");
            recoveryId = handoff.id;
          } else if (updateAccess(app.getPath("userData"), app.getVersion()).kind !== "empty") {
            throw new Error("The failed install could not confirm its update handoff.");
          }
        } catch (recoveryError) {
          logger.exception("app.updateRecoveryFailed", recoveryError);
          for (const window of BrowserWindow.getAllWindows()) window.hide();
          if (!reopens) return;
          void showUpdateProblem(language, app.getVersion(), handoff?.targetVersion)
            .catch((problemError: unknown) =>
              logger.exception("app.updateProblemFailed", problemError),
            )
            .finally(() => quitWait.beforeOwnExit())
            .finally(() => exitAfterFailedUpdate(app, () => core?.close(), null));
          return;
        }
        // Automatic installation is already inside Electron’s terminal quit event.
        if (!reopens) return;
        void quitWait
          .beforeOwnExit()
          .finally(() =>
            restartAfterFailedUpdate(
              app,
              () => {
                for (const window of BrowserWindow.getAllWindows()) window.hide();
                dialog.showMessageBoxSync({
                  type: "error",
                  title: translate(language, "update.failed.title"),
                  message: translate(language, "update.failed.title"),
                  detail: translate(language, "update.failed.detail"),
                  buttons: [translate(language, "update.failed.reopen")],
                  defaultId: 0,
                  cancelId: 0,
                  noLink: true,
                });
              },
              () => core?.close(),
              recoveryId,
            ),
          )
          .catch((exitError: unknown) => logger.exception("app.updateExitFailed", exitError));
      },
      (reopens) => {
        closingForUpdate = true;
        windowStore.markQuitting();
        appEnd.asking("update");
        if (instance.kind === "owner") instance.owner.installing(reopens);
      },
      (version, reopens) => {
        if (instance.kind !== "owner")
          throw new Error("Only the data owner can install an update.");
        handoff = prepareUpdate(
          app.getPath("userData"),
          instance.owner.identity,
          app.getVersion(),
          version,
          reopens,
        );
        closingForUpdate = true;
        windowStore.markQuitting();
        instance.owner.quitting();
        for (const window of BrowserWindow.getAllWindows()) window.hide();
      },
      offers.set,
      await testUpdateSetup(app.getPath("userData")),
    );
    offers.follow(updates);
  };

  watchAppFocus(
    app,
    () => Boolean(BrowserWindow.getFocusedWindow()),
    () => {
      refreshLoginShellEnvironments();
      core?.checkWatchedFolders();
    },
    () => {
      if (!closingForUpdate && !startWaitsForQuit() && appWindows().length === 0) {
        reopenSavedWindows();
      }
    },
  );

  // A Meeting saves what it has before the computer sleeps, and records again when it wakes.
  powerMonitor.on("suspend", () => core?.systemSleeping());
  powerMonitor.on("resume", () => core?.systemAwake());
  powerMonitor.on("shutdown", () => {
    windowStore.markQuitting();
    appEnd.asking("os");
  });
  appEnd.watchSignals();
  served.resolve();
  startupComplete = true;
  finishStartup();
  logger.info("app.startup.hostReady");
});

// Electron would answer a site's request with the first certificate in the system's store: on
// a managed Mac, an identity with the User's name. No page of IncarnaMind's needs one.
app.on("select-client-certificate", (event, _contents, _url, _list, callback) => {
  event.preventDefault();
  callback();
});

app.on("window-all-closed", () => {
  // The engine check's only window, the hidden Analyses one, may close and open again.
  if (closingLastWindowQuits(process.platform, keepsRunning()) && !engineCheckReport)
    appEnd.quit("lastWindow");
});

app.on("will-quit", (event) => {
  if (quitWait.hold(event, () => app.quit())) return;
  globalShortcut.unregisterAll();
  core?.close();
  if (!closingForUpdate) holdQuitForWatchWorker(event, logger);
});
