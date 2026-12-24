import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { type CallWatcher, type ChatModelFactory, type Core, createCore } from "../core";
import type { CallWatchProblem, SandboxProblem } from "../core/api";
import type { AppEnd } from "./appEnd";
import { createFakeCallWatcher, type FakeCalls } from "./calls/fakeWatcher";
import { callWatcherPath } from "./calls/helper";
import { createCallWatcher } from "./calls/watcher";
import { createLibraryCopiesAdapter } from "./libraryCopyStore";
import type { FileLogger } from "./log";
import { createFileLoginItem, createSystemLoginItem } from "./loginItem";
import { createSystemNotifications } from "./notifications";
import { createOpenNoteEditor } from "./openNoteEditor";
import { chooseExecutor, createElectronAdapters, systemBrowser } from "./platform";
import { RESTORE_LIBRARY } from "./startDuringQuit";
import { askAboutLibrary, showStartupError } from "./startupScreen";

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

/** How long the database stands still before a copy is made of it, which a test can't wait for. */
function testCopyQuiet(): { quietMs?: number } {
  const given =
    import.meta.env.MODE === "test" ? Number(process.env.INCARNAMIND_TEST_COPY_QUIET_MS) : NaN;
  return Number.isFinite(given) && given > 0 ? { quietMs: given } : {};
}

/**
 * After "Restart to restore": asks before anything opens the Library. The windows wait meanwhile,
 * and come back when the User opens it as it is.
 */
async function openedDamaged(params: CoreStartParams): Promise<"as it is" | "restored or quit"> {
  const windows = BrowserWindow.getAllWindows().filter((window) => window.isVisible());
  for (const window of windows) window.hide();
  if (!(await askAboutLibrary(params.logger, "asked"))) return "restored or quit";
  for (const window of windows) {
    if (window.isDestroyed()) continue;
    if (params.testNoFocus) window.showInactive();
    else window.show();
  }
  return "as it is";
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
    const paused = process.argv.includes(RESTORE_LIBRARY);
    if (paused && (await openedDamaged(params)) !== "as it is") {
      appEnd?.quit("startFailed");
      return null;
    }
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
      libraryCopies: createLibraryCopiesAdapter(app.getPath("userData"), logger, {
        paused,
        ...testCopyQuiet(),
      }),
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
