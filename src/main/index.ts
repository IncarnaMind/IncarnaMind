import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  powerMonitor,
  protocol,
} from "electron";
import type { Core } from "../core";
import { resolveLanguage } from "../core/language";
import { APP_LINK_SCHEME, appLinkIn } from "../shared/appLinks";
import { SERVED_CHANNEL } from "../shared/bridge";
import { crashReloads, logAppEnd, unexpectedEnds } from "./appEnd";
import { shownTheme, startAppearance, themeWindow, windowColour } from "./appearance";
import { watchAppFocus } from "./appFocus";
import { showDevelopmentDockIcon, windowIcon } from "./appIcon";
import { createAppLinkInbox } from "./appLinkInbox";
import { closingLastWindowQuits, keptRunning, startsWithoutWindow } from "./background";
import type { CoreHostHooks } from "./coreHost";
import { DOCUMENT_SCHEME_PRIVILEGES, serveDocumentFiles } from "./documentProtocol";
import { notifyAnotherCopyInDev } from "./instanceNotice";
import { updateRecoveryId } from "./instanceUpdate";
import { startLogging } from "./logging";
import { openedAtLogin, usesSystemLoginItems } from "./loginItemStart";
import { whenPageLoaded } from "./pageLoaded";
import { closeLateWindows, quitUnderWay } from "./quitUnderWay";
import { createQuitWait } from "./quitWait";
import { ANALYSIS_SCHEME_PRIVILEGES, CANVAS_SCHEME_PRIVILEGES } from "./schemes";
import { acquireInstance } from "./singleInstance";
import { keepSpellingOffline } from "./spelling";
import {
  quitAfterStartupProblem,
  reopenAfterQuit,
  showHostLoadFailure,
  startAgainIfStalled,
} from "./startDuringQuit";
import { serveStoppingItems } from "./stoppingItems";
import { migrateOffThread, storageFailure } from "./storageStart";
import { applyNoFocusPolicy, isNoFocusTest } from "./testFocus";
import { realHomeProblem } from "./testHome";
import { reportFullScreen, titleBarOptions } from "./titleBar";
import { keepWindowsOnScreen } from "./windowFit";
import { isAppWindow, isListeningWindow } from "./windowRoles";
import { showPreparedWindow } from "./windowShow";
import {
  cascadeWindowPlace,
  createWindowStore,
  openSavedWindows,
  savedWindows,
  type WindowPlace,
} from "./windowState";
import { limitAppZoomOnLoad } from "./zoom";

const CHECK_ENGINES_SWITCH = "check-engines";

function engineCheckDataFolder(): string {
  const folder = join(tmpdir(), "incarnamind-engine-check");
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(folder);
  return folder;
}

// A test build refuses the real home folder before anything is written. It says why on stderr and
// exits: a dialog would leave the smoke test waiting.
if (import.meta.env.MODE === "test") {
  const problem = realHomeProblem(homedir());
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

keepSpellingOffline(app);

// The log in the data folder's `logs/`, from the start, so it has what goes wrong at startup too.
const logger = startLogging(app.getPath("userData"));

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
const appEnd = ownsDataFolder ? logAppEnd(app, logger) : null;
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
  quitAfterStartupProblem(
    app,
    async () => {
      const { showUpdateProblem } = await import("./coreHostUpdates");
      await showUpdateProblem(
        logger,
        systemLanguage(),
        instance.currentVersion,
        instance.targetVersion,
      );
    },
    (error) => logger.exception("app.updateProblemFailed", error),
  );
} else if (instance.kind === "busy") {
  logger.error("app.dataFolderBusy", { folder: app.getPath("userData") });
  // Before `ready`, Linux writes an error box to stderr and shows nothing (#1493).
  quitAfterStartupProblem(
    app,
    async () => {
      const { folderRefused, startupProblem } = await import("./startupError");
      const { title, detail } = startupProblem(
        systemLanguage(),
        instance.phase === "quitting" ||
          instance.phase === "starting" ||
          instance.phase === "installing"
          ? instance.phase
          : "busy",
      );
      const refused =
        "failure" in instance &&
        folderRefused(instance.failure, systemLanguage(), app.getPath("userData"));
      dialog.showErrorBox(title, refused || detail);
    },
    (error) => logger.exception("app.dataFolderBusyDialogFailed", error),
  );
} else if (!ownsDataFolder) {
  logger.info("app.anotherCopyRunning");
  notifyAnotherCopyInDev(app.getPath("userData"), app.isPackaged, reportLock);
  // Runs before Chromium creates threads or child processes; no `app.quit` in the owner's log.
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
      void import("./startupError").then(({ startupProblem }) => {
        const { title, detail } = startupProblem(systemLanguage(), "stalled");
        dialog.showErrorBox(title, detail);
      });
    },
    logger,
    instance.owner.previousOwner,
  );
}

let hostHooks: CoreHostHooks | undefined;
const quitAsked = quitUnderWay(app);
const startWaitsForQuit = reopenAfterQuit(
  app,
  quitAsked,
  () => hostHooks?.canReopenAfterUpdate() ?? true,
  logger,
);

if (engineCheckReport && ownsDataFolder) {
  app.whenReady().then(async () => {
    app.dock?.hide();
    const { runEngineCheck } = await import("./engineCheck");
    return runEngineCheck(engineCheckReport, logger);
  });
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
const quitting = () => closingForUpdate || quitAsked();
closeLateWindows(app, quitting, () => BrowserWindow.getAllWindows());
const shownWindows = new WeakSet<BrowserWindow>();
const served = Promise.withResolvers<void>();
ipcMain.handle(SERVED_CHANNEL, () => served.promise);
const stoppingItems = serveStoppingItems(app.getPath("userData"), logger, isFromOurRenderer);

const DEFAULT_WINDOW_SIZE = { width: 1280, height: 800 };
const MIN_WINDOW_SIZE = { width: 640, height: 460 };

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
    minWidth: Math.min(MIN_WINDOW_SIZE.width, place.width),
    minHeight: Math.min(MIN_WINDOW_SIZE.height, place.height),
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
      // `INCARNAMIND_TEST_NO_FOCUS=1` opens windows unfocused under macOS accessory policy; keep
      // Chromium from throttling `requestAnimationFrame` to 1 Hz during automated runs.
      ...(testNoFocus && { backgroundThrottling: false }),
    },
  });
  limitAppZoomOnLoad(window);
  const shouldFocus = options?.focus !== false;
  windowIds.set(window, id);
  if (shouldFocus) rememberMru(window);
  else appendMru(window);
  const contentsId = window.webContents.id;
  hostHooks?.attachWindow(window);
  const onFocused = () => {
    rememberMru(window);
    hostHooks?.setFocusedMenuWindow(window);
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
  window.on("closed", () => {
    forgetMru(window);
    hostHooks?.forgetMenuWindow(contentsId);
    if (closingLastWindowQuits(process.platform, keepsRunning()) && appWindows().length === 0)
      appEnd?.quit("lastWindow");
  });
  reopenAfterCrash(window);
  appEnd?.watchSessionEnd(window, {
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

  // Links open in the User's browser or mail app, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (hostHooks) {
      hostHooks.openExternal(url).catch(() => undefined);
    } else {
      void import("./openLink").then((module) => module.openLink(url)).catch(() => undefined);
    }
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => {
    if (event.url !== window.webContents.getURL()) event.preventDefault();
  });

  // The window's name: the core keeps each window's tabs, groups and sidebar under it.
  const query = { window: id, ...(testHooks && { testHooks: "1" }) };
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

app.whenReady().then(async () => {
  if (!ownsDataFolder || engineCheckReport) return;
  if (instance.kind === "owner") instance.owner.starting();
  applyNoFocusPolicy(app, testNoFocus);
  if (!testNoFocus) showDevelopmentDockIcon();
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
      return storageFailure(error);
    },
  );
  startAppearance(app.getPath("userData"));
  keepWindowsOnScreen(appWindows, MIN_WINDOW_SIZE);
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
  let bootCoreHost: typeof import("./coreHost")["bootCoreHost"];
  try {
    ({ bootCoreHost } = await import("./coreHost"));
  } catch (error) {
    await showHostLoadFailure(error, {
      hideWindows: () => {
        for (const window of BrowserWindow.getAllWindows()) window.hide();
      },
      logger,
      language: systemLanguage,
      loadStartupError: () => import("./startupError"),
      showMessageBox: (options) => dialog.showMessageBox(options),
      showErrorBox: (title, content) => dialog.showErrorBox(title, content),
      app,
      quit: () => appEnd?.quit("startFailed"),
    });
    return;
  }
  const booted = await bootCoreHost({
    logger,
    appEnd,
    instance,
    windowStore,
    quitWait,
    endsToTell,
    dataDirOverride,
    rendererUrl,
    testHooks,
    testNoFocus,
    systemLoginItems,
    initialKeepsRunning: keepsRunning,
    closingForUpdate: () => closingForUpdate,
    quitting,
    setClosingForUpdate: () => {
      closingForUpdate = true;
    },
    isFromOurRenderer,
    canvasDrawing: (page, id) => id && stoppingItems.drawing(page, { kind: "canvas", id }),
    appWindows,
    listeningWindows,
    windowIdOf,
    openNewWindow,
    showFront,
    showFrontAndSend,
    reopenSavedWindows,
    onCoreCreated: (created) => {
      core = created;
    },
    onCoreReady: () => appLinks.coreUp(),
    onHooksReady: (hooks) => {
      hostHooks = hooks;
      keepsRunning = hooks.keepsRunning;
      onReadyToUse = hooks.onReadyToUse;
    },
    storage,
    started,
  });
  if (!booted) return;

  watchAppFocus(
    app,
    () => Boolean(BrowserWindow.getFocusedWindow()),
    () => {
      hostHooks?.refreshLoginShellEnvironments();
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
    appEnd?.asking("os");
  });
  appEnd?.watchSignals();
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
    appEnd?.quit("lastWindow");
});

if (ownsDataFolder) {
  app.on("will-quit", (event) => {
    if (quitWait.hold(event, () => app.quit())) return;
    globalShortcut.unregisterAll();
    if (quitWait.holdClose(event, () => app.quit(), closingForUpdate)) return;
    if (!closingForUpdate) hostHooks?.holdQuitForWatchWorker(event);
  });
}
