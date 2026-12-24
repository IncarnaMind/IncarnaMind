import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  shell,
} from "electron";
import {
  type CallWatcher,
  type ChatModelFactory,
  type Core,
  createCore,
  resolveLanguage,
} from "../core";
import type { CallWatchProblem, SandboxProblem } from "../core/api";
import { DataFromNewerVersionError } from "../core/errors";
import type { Language } from "../core/language";
import { translate } from "../shared/i18n";
import { systemReason } from "../shared/systemReasons";
import type { AppEnd } from "./appEnd";
import { createFakeCallWatcher, type FakeCalls } from "./calls/fakeWatcher";
import { callWatcherPath } from "./calls/helper";
import { createCallWatcher } from "./calls/watcher";
import { libraryLoss, moveLibraryAside } from "./libraryAside";
import type { FileLogger } from "./log";
import { createFileLoginItem, createSystemLoginItem } from "./loginItem";
import { createSystemNotifications } from "./notifications";
import { createOpenNoteEditor } from "./openNoteEditor";
import { chooseExecutor, createElectronAdapters, systemBrowser } from "./platform";
import { saveProblemReport } from "./saveProblemReport";
import { relaunchOptions } from "./startDuringQuit";
import {
  DOWNLOAD_BUTTON,
  FOLDER_BUTTON,
  RELAUNCH_BUTTON,
  RELEASES_PAGE,
  REPORT_BUTTON,
  START_EMPTY_BUTTON,
  startupDialog,
} from "./startupError";

export interface CoreStartParams {
  logger: FileLogger;
  appEnd: AppEnd | null;
  dataDirOverride: string | undefined;
  testNoFocus: boolean;
  systemLoginItems: boolean;
  isFromOurRenderer(event: IpcMainInvokeEvent | IpcMainEvent): boolean;
  appWindows(): BrowserWindow[];
  windowIdOf(window: BrowserWindow): string;
  storage: Promise<unknown>;
}

async function testChatModel(): Promise<ChatModelFactory | undefined> {
  if (import.meta.env.MODE === "test" && process.env.INCARNAMIND_FAKE_CHAT === "1") {
    const { createFakeChatModel } = await import("./fakeChatModel");
    return createFakeChatModel;
  }
  return undefined;
}

function testSandboxProblem(): { problem?: SandboxProblem } {
  const given =
    import.meta.env.MODE === "test" ? process.env.INCARNAMIND_TEST_SANDBOX_PROBLEM : undefined;
  return given ? { problem: JSON.parse(given) as SandboxProblem } : {};
}

export function testCanvasMemory(): { memoryLimitMb?: number } {
  const given =
    import.meta.env.MODE === "test" ? Number(process.env.INCARNAMIND_TEST_CANVAS_MEMORY_MB) : NaN;
  return Number.isFinite(given) && given > 0 ? { memoryLimitMb: given } : {};
}

function callWatching(logger: FileLogger): { callWatcher?: CallWatcher } {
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

async function showStartupError(logger: FileLogger, error: unknown): Promise<void> {
  logger.exception("app.startFailed", error);
  const language = resolveLanguage("system", app.getPreferredSystemLanguages());
  const dataDir = app.getPath("userData");
  const options = startupDialog(error, language, dataDir);
  const ask = () => dialog.showMessageBox({ type: "error", ...options });
  const lost = libraryLoss(error) !== null;
  let { response } = await ask();
  while (response === REPORT_BUTTON || (lost && response === START_EMPTY_BUTTON)) {
    if (response === START_EMPTY_BUTTON) {
      if (startEmpty(logger, dataDir, language)) return;
      ({ response } = await ask());
      continue;
    }
    await saveProblemReport(null, dataDir, language).catch((reportError: unknown) => {
      logger.exception("problemReport.failed", reportError);
      const words = reportError instanceof Error ? reportError.message : String(reportError);
      const reason = systemReason(words);
      dialog.showErrorBox(
        translate(language, "problemReport.failed"),
        reason ? translate(language, reason) : words,
      );
    });
    ({ response } = await ask());
  }
  if (error instanceof DataFromNewerVersionError) {
    if (response === DOWNLOAD_BUTTON) {
      await systemBrowser.open(RELEASES_PAGE).catch((openError: unknown) => {
        logger.exception("app.startFailed", openError);
      });
    }
    return;
  }
  if (lost) {
    if (response === FOLDER_BUTTON) {
      const failure = await shell.openPath(dataDir);
      if (failure) logger.error("app.dataFolderNotShown", { error: failure });
    }
    return;
  }
  if (response === RELAUNCH_BUTTON) relaunch();
}

function relaunch(): void {
  app.releaseSingleInstanceLock();
  app.relaunch(relaunchOptions());
}

/** Whether the Library's files were moved aside, and IncarnaMind opens again without them. */
function startEmpty(logger: FileLogger, dataDir: string, language: Language): boolean {
  try {
    moveLibraryAside(dataDir);
  } catch (error) {
    logger.exception("app.startEmptyFailed", error);
    const words = error instanceof Error ? error.message : String(error);
    const reason = systemReason(words);
    dialog.showErrorBox(
      translate(language, "error.startup.library.notMoved"),
      reason ? translate(language, reason) : words,
    );
    return false;
  }
  logger.info("app.startEmpty");
  relaunch();
  return true;
}

export async function startMainCore(params: CoreStartParams): Promise<Core | null> {
  const { logger, appEnd } = params;
  const [createChatModel, sandbox, held] = await Promise.all([
    testChatModel(),
    chooseExecutor(logger).then((found) => ({ ...found, ...testSandboxProblem() })),
    params.storage,
  ]);
  const { executor, problem: sandboxProblem } = sandbox;
  try {
    if (held) throw held;
    const adapters = await createElectronAdapters(logger, {
      dataDirIsDefault: params.dataDirOverride === undefined,
    });
    logger.info("app.startup.adaptersReady");
    const openNoteEditor = createOpenNoteEditor({
      windows: params.appWindows,
      trusted: params.isFromOurRenderer,
      log: logger,
    });
    const core = createCore({
      ...adapters,
      agents: { ...adapters.agents, openNoteEditor },
      notifications: createSystemNotifications(params.appWindows, params.windowIdOf, {
        noFocus: params.testNoFocus,
      }),
      ...callWatching(logger),
      loginItem: params.systemLoginItems
        ? createSystemLoginItem({
            platform: process.platform,
            app,
            program: process.env.APPIMAGE ?? process.execPath,
            configHome: process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
            openUrl: (url) => systemBrowser.open(url),
            log: logger,
          })
        : createFileLoginItem(app.getPath("userData")),
      ...(executor && { executor }),
      ...(sandboxProblem && { sandboxProblem }),
      ...(createChatModel && { createChatModel }),
    });
    logger.info("app.startup.coreReady");
    return core;
  } catch (error) {
    for (const window of BrowserWindow.getAllWindows()) window.hide();
    await showStartupError(logger, error);
    appEnd?.quit("startFailed");
    return null;
  }
}
