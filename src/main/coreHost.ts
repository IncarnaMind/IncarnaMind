import { app, BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, ipcMain } from "electron";
import { type Core, resolveLanguage, type Settings } from "../core";
import type { Language } from "../core/language";
import { EVENT_CHANNEL, FILES_CHANNELS } from "../shared/bridge";
import type { AppEnd, unexpectedEnds } from "./appEnd";
import { followAppearance } from "./appearance";
import { serveBackground } from "./backgroundHost";
import { serveCanvasAsks } from "./canvasAsks";
import { serveCanvasExports } from "./canvasExport";
import { allowCanvases, type CanvasOptions, serveCanvases } from "./canvases";
import { startMainCore, testCanvasMemory } from "./coreHostSetup";
import { runReadyUpdates } from "./coreHostUpdates";
import { serveFileActions } from "./files";
import { serveCoreMethods } from "./ipc";
import type { FileLogger } from "./log";
import { servePermissionGuide } from "./meetings/guide";
import { serveMeetingPanel } from "./meetings/panel";
import { watchSummaryClosing } from "./meetings/summaryClosing";
import { forgetMenuWindow, installAppMenu, setFocusedMenuWindow } from "./menu";
import { serveNoteTurnStream } from "./noteTurnStream";
import { openLink } from "./openLink";
import { whenPageLoaded } from "./pageLoaded";
import { refreshLoginShellEnvironments } from "./platform";
import type { createQuitWait } from "./quitWait";
import { serveProblemReport } from "./saveProblemReport";
import type { Instance } from "./singleInstance";
import { serveDictionary } from "./spelling";
import { RESTORE_LIBRARY, relaunchOptions } from "./startDuringQuit";
import { guardQuit } from "./unsavedChanges";
import { serveUpdateOffers } from "./updateOffer";
import { canReopenAfterUpdate, registerUpdateCheck } from "./updater";
import { holdQuitForWatchWorker } from "./watchQuit";
import type { createWindowStore } from "./windowState";

export interface CoreHostHooks {
  attachWindow(window: BrowserWindow): void;
  setFocusedMenuWindow(window: BrowserWindow): void;
  forgetMenuWindow(contentsId: number): void;
  canReopenAfterUpdate(): boolean;
  holdQuitForWatchWorker(event: Electron.Event): void;
  refreshLoginShellEnvironments(): void;
  openExternal(url: string): Promise<void>;
  keepsRunning(): boolean;
  onReadyToUse(): Promise<void>;
}

export interface CoreHostParams {
  logger: FileLogger;
  appEnd: AppEnd | null;
  instance: Instance;
  windowStore: ReturnType<typeof createWindowStore>;
  quitWait: ReturnType<typeof createQuitWait>;
  endsToTell: ReturnType<typeof unexpectedEnds>;
  dataDirOverride: string | undefined;
  rendererUrl: string | undefined;
  testHooks: boolean;
  testNoFocus: boolean;
  systemLoginItems: boolean;
  initialKeepsRunning: () => boolean;
  closingForUpdate: () => boolean;
  quitting: () => boolean;
  setClosingForUpdate(): void;
  isFromOurRenderer(event: IpcMainInvokeEvent | IpcMainEvent): boolean;
  canvasDrawing: CanvasOptions["drawing"];
  appWindows(): BrowserWindow[];
  listeningWindows(): BrowserWindow[];
  windowIdOf(window: BrowserWindow): string;
  openNewWindow(): BrowserWindow | null;
  showFront(): BrowserWindow | null;
  showFrontAndSend(channel: string, ...message: unknown[]): void;
  reopenSavedWindows(): BrowserWindow;
  onCoreCreated(core: Core): void;
  onHooksReady(hooks: CoreHostHooks): void;
  onCoreReady(): void;
  storage: Promise<unknown>;
  started: PromiseWithResolvers<Core>;
}

function exposeCore(core: Core, params: CoreHostParams): void {
  serveCoreMethods(core, params.isFromOurRenderer);
  const tellNoteTurn = serveNoteTurnStream(params.isFromOurRenderer);
  core.on("agents.noteTurn", (turn) => tellNoteTurn(params.listeningWindows(), turn));
  core.onAnyEvent((name, payload) => {
    if (name === "agents.noteTurn") return;
    if (name === "agents.citationShown" || name === "agents.opened") {
      const brings =
        name === "agents.citationShown" ||
        (payload !== null && "front" in payload && payload.front);
      if (params.closingForUpdate()) return;
      const [target] = params.appWindows();
      if (!target) {
        const window = params.reopenSavedWindows();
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
      if (brings) params.showFront();
      return;
    }
    for (const window of params.listeningWindows()) {
      if (!window.isDestroyed()) window.webContents.send(EVENT_CHANNEL, name, payload);
    }
  });
}

function installMenuInLanguage(core: Core, params: CoreHostParams): void {
  const developer = !app.isPackaged;
  let shown: Language | null = null;
  const install = (language: Language) => {
    if (language === shown) return;
    shown = language;
    installAppMenu(language, {
      developer,
      windows: params.appWindows,
      newWindow: () => void params.openNewWindow(),
      openSettings: () => params.showFrontAndSend(FILES_CHANNELS.menuCommand, "settings.open"),
      quit: (by) => params.appEnd?.quit(by),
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

/** Loads and starts the core and all post-paint host services after the first window paints (#2006). */
export async function bootCoreHost(params: CoreHostParams): Promise<boolean> {
  const { logger, appEnd, instance, windowStore, quitWait } = params;
  const canvasSessionReady = Promise.withResolvers<void>();
  const core = await startMainCore({ ...params, canvasSessionReady: canvasSessionReady.promise });
  if (!core) return false;

  params.onCoreCreated(core);
  params.onCoreReady();
  params.started.resolve(core);
  exposeCore(core, params);
  await serveCanvases(core, {
    log: logger,
    trusted: params.isFromOurRenderer,
    ...testCanvasMemory(),
    drawing: params.canvasDrawing,
  });
  canvasSessionReady.resolve();
  serveDictionary(params.isFromOurRenderer);
  serveCanvasAsks(core, { log: logger, trusted: params.isFromOurRenderer });
  serveCanvasExports(core, { log: logger, trusted: params.isFromOurRenderer });
  followAppearance(core, app.getPath("userData"), logger);

  const attachWindow = (window: BrowserWindow) => {
    allowCanvases(window, () => core, logger);
    watchSummaryClosing(window, async () => (await core.getSettings()).language);
  };
  for (const window of params.appWindows()) attachWindow(window);
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && params.appWindows().includes(focused)) setFocusedMenuWindow(focused);

  const settleQuit = guardQuit(
    core,
    () => BrowserWindow.getFocusedWindow() ?? params.appWindows()[0] ?? null,
    () => appEnd?.quit("unsavedChoice"),
  );
  app.on("before-quit", (event) => {
    if (!event.defaultPrevented) windowStore.markQuitting();
    if (instance.kind === "owner") instance.owner.quitting(event.defaultPrevented);
  });
  registerUpdateCheck(core);
  const offers = serveUpdateOffers({
    core,
    appWindows: params.appWindows,
    trusted: params.isFromOurRenderer,
    log: logger,
  });
  serveFileActions(core, {
    dataDir: app.getPath("userData"),
    trusted: params.isFromOurRenderer,
    logger,
    takeUnexpectedEnd: params.endsToTell.take,
    openNewWindow: () => void params.openNewWindow(),
  });
  serveProblemReport(core, app.getPath("userData"), params.isFromOurRenderer);
  serveMeetingPanel(core, {
    rendererUrl: params.rendererUrl,
    appWindows: params.appWindows,
    trusted: params.isFromOurRenderer,
    quitting: params.quitting,
    mac: process.platform === "darwin",
    log: logger,
    testHooks: params.testHooks,
    noFocus: params.testNoFocus,
  });
  let restarting = false;
  const restart = (by: "permissionRestart" | "restoreRestart", args?: string[]) => {
    if (restarting) return;
    restarting = true;
    void settleQuit()
      .then((ok) => {
        if (!ok) {
          restarting = false;
          return;
        }
        app.relaunch(relaunchOptions(args));
        appEnd?.quit(by);
      })
      .catch((error: unknown) => {
        restarting = false;
        logger.exception("app.restartFailed", error, { by });
      });
  };
  ipcMain.on(FILES_CHANNELS.restartToRestore, (event) => {
    if (params.isFromOurRenderer(event)) restart("restoreRestart", [RESTORE_LIBRARY]);
  });
  servePermissionGuide({
    rendererUrl: params.rendererUrl,
    appWindows: params.appWindows,
    trusted: params.isFromOurRenderer,
    restart: () => restart("permissionRestart"),
    testHooks: params.testHooks,
  });
  const background = serveBackground({
    core,
    dataDir: app.getPath("userData"),
    log: logger,
    showWindow: () => void params.showFront(),
    showMeeting: (mindId) =>
      params.showFrontAndSend(EVENT_CHANNEL, "meetings.notesShown", { mindId }),
    showSettings: () => params.showFrontAndSend(FILES_CHANNELS.menuCommand, "settings.open"),
    showOffer: () => params.showFrontAndSend(EVENT_CHANNEL, "meetings.offerShown", null),
    showOfferLinkFailure: () =>
      params.showFrontAndSend(EVENT_CHANNEL, "meetings.offerLinkFailed", null),
    keepRunning: params.initialKeepsRunning(),
    quit: () => appEnd?.quit("tray"),
    testHooks: params.testHooks,
  });
  installMenuInLanguage(core, params);

  params.onHooksReady({
    attachWindow,
    setFocusedMenuWindow,
    forgetMenuWindow,
    canReopenAfterUpdate,
    holdQuitForWatchWorker: (event) => holdQuitForWatchWorker(event, logger),
    refreshLoginShellEnvironments,
    openExternal: (url) => openLink(url),
    keepsRunning: background.keepsRunning,
    onReadyToUse: () =>
      runReadyUpdates({
        core,
        logger,
        appEnd,
        instance,
        windowStore,
        quitWait,
        appWindows: params.appWindows,
        settleQuit,
        setClosingForUpdate: params.setClosingForUpdate,
        offers,
        testHooks: params.testHooks,
      }),
  });
  return true;
}
