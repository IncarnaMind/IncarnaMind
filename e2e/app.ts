import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  type BrowserContext,
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import type { EmbeddingModelSource, SystemCalendarEvent } from "../src/core/adapters";
import { AGENT_CLIENT_DEFINITIONS } from "../src/core/agents/clients";
import {
  type AgentLaunch,
  type AssistantPlace,
  CHOSEN_PROVIDER_FLOWS,
  type CoreBridge,
  type ExampleGroup,
  type ExportFormat,
  type SaveChatProviderInput,
} from "../src/core/api";
import type { FakeSystemCalendar, SystemCalendarFixture } from "../src/core/calendars/fakeSystem";
import { migrate, openDatabase } from "../src/core/storage";
import type { FakeTranscriberOptions } from "../src/core/transcription/fake";
import { ensureWorkspace } from "../src/core/workspace";
import type { BackgroundTestHooks } from "../src/main/backgroundHost";
import type { FakeCalls } from "../src/main/calls/fakeWatcher";
import { appDataFolder, ownAiFolders } from "../src/main/conversationsFolder";
import { LOG_FILE } from "../src/main/log";
import { EVENT_CHANNEL } from "../src/shared/bridge";
import type { DocumentLocation } from "../src/shared/documentViewer";
import { cellsText, fittedQuote, momentFound, quoteState } from "../src/shared/helpQuotes";
import { translate } from "../src/shared/i18n";
import type { MessageKey } from "../src/shared/i18n/types";
import { defaultHelpKeys, HELP_SHORTCUTS, type HelpKeys } from "../src/shared/meetingHelp";
import type { TestHooks } from "../src/shared/testHooks";
import { type FakeOpenAIServer, signInAt } from "../tests/helpers/fakeOpenAI";
import { APP_ARGS, assertInTemporaryFolder, homeEnv, KEYCHAIN_ARGS } from "../tests/helpers/home";
import {
  allItemByKey,
  allPage,
  fromFolderMenu,
  openAll,
  openFolderInAll,
  sidebarFolder,
} from "./all";
import { type Engine, launchEnvironment, standIns } from "./launchEnvironment";
import { assertPackagedMain, mainExecutable } from "./lifecycle";
import { assertTestBuild } from "./testBuild";

const appDir = resolve(__dirname, "..");

// CI runs two workers, each on a virtual display of its own: windows on one display take the
// keyboard focus from each other and share its clipboard.
const displays = (process.env.INCARNAMIND_DISPLAYS ?? "").split(",").filter(Boolean);
const workerIndex = Number(process.env.TEST_PARALLEL_INDEX);
if (displays.length > 0 && Number.isInteger(workerIndex)) {
  process.env.DISPLAY = displays[workerIndex % displays.length];
}

// Set by the named-specs workflow (docs/agents/checks.md): every test keeps its app's trace,
// video and window picture, not only a failed one. Playwright's own settings leave an Electron
// app out, so the launch opts in.
const KEEP_ARTIFACTS = process.env.INCARNAMIND_KEEP_ARTIFACTS === "1";

/**
 * The apps this test launched that are still open, by the data folder each
 * runs on: `removeDataFolder` closes them, keeping a picture of the window if
 * the test failed.
 */
const openApps = new Map<ElectronApplication, string>();
// Playwright’s Windows handle is a shell; cache the main PID before it can stop answering (#2022).
const mainProcessIds = new WeakMap<ElectronApplication, number>();
/** The apps whose close the harness or a test asked for: their process ending is no surprise. */
const closeAsked = new WeakSet<ElectronApplication>();

interface EarlyExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Seconds from the launch to the process ending. */
  seconds: number;
}
/** By data folder: how its last app's process ended, when nothing had asked it to close. */
const endedEarly = new Map<string, EarlyExit>();
/** By data folder: its last app, whether its connection has closed, and when its process ends. */
const watched = new Map<
  string,
  { app: ElectronApplication; connectionClosed: boolean; exited: Promise<void> }
>();

/**
 * Keeps how the app's process ends, which is gone once it has: a test whose app dies under it
 * fails with Playwright's "Target page, context or browser has been closed" and nothing else (#3000).
 */
function watchExit(app: ElectronApplication, dataDir: string): void {
  const launchedAt = Date.now();
  endedEarly.delete(dataDir);
  const close = app.close.bind(app);
  app.close = () => {
    closeAsked.add(app);
    return close();
  };
  const { promise: exited, resolve } = Promise.withResolvers<void>();
  const watching = { app, connectionClosed: false, exited };
  watched.set(dataDir, watching);
  app.once("close", () => {
    watching.connectionClosed = true;
  });
  app.process().once("exit", (code, signal) => {
    if (!closeAsked.has(app)) {
      endedEarly.set(dataDir, { code, signal, seconds: (Date.now() - launchedAt) / 1000 });
    }
    resolve();
  });
}

/**
 * A page's connection closes as its process dies, a moment before the process's exit is heard, so a
 * test that failed on it reaches its teardown first: wait for the exit of an app that went away
 * without being asked to close.
 */
async function settleEarlyExit(dataDir: string): Promise<void> {
  const last = watched.get(dataDir);
  if (!last?.connectionClosed || closeAsked.has(last.app)) return;
  let timer: NodeJS.Timeout | undefined;
  const gone = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 3_000);
  });
  try {
    await Promise.race([last.exited, gone]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How the last app launched on `dataDir` ended, when its process ended before its test closed it:
 * the signal or exit code, and how long after the launch. Null for an app still running or closed
 * by the test.
 */
export function describeEarlyExit(dataDir: string): string | null {
  const ended = endedEarly.get(dataDir);
  if (!ended) return null;
  const how = ended.signal ? `signal ${ended.signal}` : `exit code ${ended.code}`;
  return `The app's process ended ${ended.seconds.toFixed(1)} s after it launched, before the test closed it: ${how}.`;
}

export interface RunningApp {
  app: ElectronApplication;
  window: Page;
}

export interface LaunchOptions {
  /**
   * Every chat model is the scripted one in `src/main/fakeChat/`, so
   * Questions are answered with no network or keys. Needs a test build
   * (`npm run test:smoke` makes one).
   */
  fakeChat?: boolean;
  /**
   * Test-only CLI switch (#4255): shows the retired assistant panel at the right of the window so
   * specs that still exercise the old panel keep running until it is removed after the alpha.
   */
  assistantPanel?: boolean;
  /**
   * Where Ollama is: a local server standing in for it (the app's `OLLAMA_HOST`).
   */
  ollama?: string;
  /**
   * Set, the app really asks the Ollama at `ollama` whether it runs, and opening Ollama's app
   * only counts (`ollamaAppOpened`). Without it, the scripted chat model's Ollama always runs.
   */
  ollamaApp?: "installed" | "missing";
  /** The LM Studio and Unsloth Studio on this computer are never asked: those named here, by catalog id, run and list these models. */
  localServers?: Record<string, string[]>;
  /**
   * Where crash reports go: a test build offers them only with this, and
   * ignores the DSN a real build is made with. Point it at a local server.
   */
  sentryDsn?: string;
  /**
   * Where usage data goes: a test build sends it only with this, to a local
   * server standing in for PostHog, and ignores the project a real build is
   * made with. `testerBuild`: as a test build (for invited testers) would, on until the
   * User turns it off.
   */
  usageData?: { host: string; testerBuild?: boolean };
  /**
   * The app ships its examples (`resources/examples`), so a first run makes the example Mind
   * with "Get started" and opens on Home (`openExample` brings it in front). Without, a test
   * build ships none.
   */
  examples?: boolean;
  /**
   * A fresh profile opens on the first run's setup (#3296), as every other build does: a test
   * build otherwise opens straight on Home. Implies `examples`; the launch then waits for
   * the setup page or the sidebar, whichever the profile opens on.
   */
  firstRunSetup?: boolean;
  /**
   * The app's home folder, for a test that looks at what the app writes there. Without one,
   * each launch gets its own temporary home, so nothing the app writes there is the User's.
   */
  home?: string;
  /**
   * Where Look up asks Crossref and arXiv: a local server standing in for
   * both (tests/helpers/referenceServices.ts). A test build honours it.
   */
  referenceLookup?: string;
  /**
   * Where Find sources asks its providers: a local server standing in for
   * all of them (tests/helpers/sourceServices.ts). A test build honours it.
   */
  sources?: string;
  /**
   * A JSON file of Connectors directory entries in place of the list that
   * ships with the app, e.g. one served by a local stand-in. A test build honours it.
   */
  connectorDirectory?: string;
  /** Where the Connectors search asks the MCP Registry: a local stand-in. A test build honours it. */
  connectorRegistry?: string;
  /**
   * Where the ChatGPT plan signs in and asks: the origin of a local server
   * standing in for OpenAI (tests/helpers/fakeOpenAI.ts). A test build honours it.
   */
  chatGpt?: string;
  /** A local stand-in for GitHub and Copilot at this origin, where the Copilot plan signs in and asks. */
  copilot?: string;
  /**
   * Where the Claude account signs in and asks: the origin of a local server
   * standing in for Anthropic (tests/helpers/fakeAnthropic.ts). A test build honours it.
   */
  claude?: string;
  /** How long the Claude sign-in waits for its code, in milliseconds. A test build honours it. */
  claudeSignInMs?: number;
  /**
   * Leaves the window at the size and place it opened at, instead of making
   * it `WINDOW_SIZE`: for a test of how the window opens.
   */
  keepWindow?: boolean;
  /**
   * What a Meeting's fake capture does with the computer's sound: plays a
   * tone (by default), is denied, or gives only silence. The microphone is
   * always a fake that makes a tone: no test opens a device.
   */
  computerSound?: "allowed" | "denied" | "silent";
  /**
   * What the Meeting's fake microphone does: makes a tone (by default), is denied and says so,
   * gives only silence, opens and gives no audio at all, or waits for the system's permission
   * prompt until the test answers it.
   */
  microphone?: "allowed" | "denied" | "waiting" | "silent" | "nothing";
  /**
   * Where the guide for a permission added by hand opens, whatever the screen: in a window
   * beside System Settings, or as text in the app's window. Without it, the system decides.
   */
  permissionGuide?: "beside" | "inline";
  /** A copy with no way to record audio: Record says so. */
  noAudioEngine?: boolean;
  /** What a Meeting's fake speech-to-text engine does: slow, failing to read stretches, failing over. */
  transcriber?: FakeTranscriberOptions;
  /**
   * The port of a local server standing in for the web (#128): web search's
   * fetcher connects there for every host, its guard still deciding. A test
   * build honours it.
   */
  web?: number;
  /** How long keeping a page as it looks may take, in milliseconds. A test build honours it. */
  lookLimit?: number;
  /**
   * What the fake text recognition model reads on each scanned page (#397):
   * a JSON file of a `FakeScanScript`. Without, it reads nothing on them.
   */
  scans?: string;
  /** How many scans are read at once (#1502), whatever the computer. A test build honours it. */
  scansAtOnce?: number;
  /**
   * The search model's files at a stand-in, and IncarnaMind's copies at others (#1578): a
   * `{ source, copies }` the core's model downloads take instead. Needs a test build.
   */
  modelDownloads?: {
    source: EmbeddingModelSource;
    copies: Record<string, { url: string }>;
    speech?: { model: EmbeddingModelSource; vad: EmbeddingModelSource };
  };
  /**
   * An HTML file the app opens in a hidden window of its own and offers as the
   * one window a Meeting can read (ADR-0031), captured as a tab is: no test
   * captures a real window or screen. Without, a Meeting reads none.
   */
  sharedWindow?: string;
  /**
   * The scripted Task that asks for approval and writes files (src/main/scriptedTask.ts),
   * started with `startScriptedTask`. Needs a test build.
   */
  scriptedTasks?: boolean;
  /**
   * How long after a new version of a Document contradiction watch checks its
   * Folder's Minds (#112), instead of 30 seconds. Needs a test build.
   */
  contradictionWatchDelayMs?: number;
  /**
   * Starts Electron with Chromium's sandbox on Linux too, as the User's app runs: Playwright
   * starts it with --no-sandbox there otherwise, and Analyses don't run without the sandbox.
   * CI's Linux runners give Electron's sandbox helper the rights it needs (ci.yml).
   */
  sandboxed?: boolean;
  /**
   * The window may say when the app runs without its sandbox (#1179), which a test build keeps
   * quiet otherwise, as Playwright starts every test on Linux with --no-sandbox. "switch": the
   * app is started with --no-sandbox; "environment": with ELECTRON_DISABLE_SANDBOX; "on": with
   * its sandbox, where the line must not show. The sandbox is on in the last two on Linux too.
   */
  sandboxNotice?: "switch" | "environment" | "on";
  /**
   * The stubbed updater's release (#1042): its check finds `version`, which downloads at once where
   * the copy `installable`, and its install leaves `update-installed` in the data folder. Without
   * it a test build checks for nothing.
   */
  update?: { version: string; installable: boolean };
  /**
   * The engines the app runs for real instead of as stand-ins (every other one stays one): for a
   * check by hand, a nightly run or a recording of the app as the User runs it, never a smoke spec.
   * The model of a real engine is in the data folder already, or downloads into it from its
   * own host; a test build reaches no model host otherwise. The search model's reranking model
   * follows "embedder". "transcriber" leaves audio capture a stand-in (`microphone`, `computerSound`).
   */
  real?: readonly Engine[];
  /** A stand-in for TypeSafe's hosted Jev, at this base URL. */
  jev?: string;
  /** A stand-in for every decision model host (#1907), at this base URL. */
  decisions?: string;
  /** Whether a measured decision model reads checks by default (#3118). Left out: as it ships. */
  decisionsByDefault?: boolean;
  /**
   * A stand-in for Google Calendar and Microsoft 365 (#190), at this origin
   * (tests/helpers/fakeCalendars.ts). Without it a test build offers neither.
   */
  calendars?: string;
  /** What the Mac's calendar holds and answers (#190), on any system. Without it there is none. */
  systemCalendar?: SystemCalendarFixture;
  /** How often calendars are read while the app runs, in milliseconds, instead of 5 minutes. */
  calendarSyncMs?: number;
  /**
   * The command that stands in for the User's Claude Code when a Check runs in the background
   * (#3606). Without it a test build runs none, and a Check asks by the link.
   */
  ownAi?: string;
  /** The command that stands in for the User's Codex the same way (#3639). */
  ownCodex?: string;
  /** The command that stands in for the User's OpenCode in a Note's conversation (#3653). */
  ownOpenCode?: string;
  /** Documents wait to be read until the test lets them go (`releaseReading`, #3906). Test build only. */
  holdReading?: boolean;
  /**
   * Origin of a local HTTP server standing in for the one-press Claude Code installer (#3638).
   */
  claudeInstaller?: string;
  /**
   * More of the app's environment, by name: a made-up credential, or a switch such as
   * ELECTRON_DISABLE_SANDBOX. Nothing else comes from the test's own (`launchEnvironment`), and
   * a trace keeps all of it, so never a real key.
   */
  extraEnv?: Record<string, string>;
  /** More arguments for the app's start, after its own: a link a system passes on (#3534). */
  extraArgs?: readonly string[];
  /** Keeps the app's trace at `tracePath` when it closes, as INCARNAMIND_KEEP_ARTIFACTS does, without the video. */
  trace?: boolean;
  /** Chromium switches the app starts with, such as a proxy that stands in for the network. */
  switches?: readonly string[];
  /**
   * The pages see the system's light or dark as Electron gives it (#1262), not the light that
   * every page is shown otherwise so a spec reads the same on any computer.
   */
  systemColours?: boolean;
  /**
   * Folders the app looks in for agents' apps, each inside the temporary folder: a test that
   * wants an agent found on this computer makes its app there. None by default, so the agents
   * found are only those whose settings the test put in its home folder, never this computer's.
   */
  agentApps?: readonly string[];
  /**
   * The system's own file manager, browser and the apps files and links open in, for a spec that
   * truly needs them. Without it, every launch records what it was asked to open and opens
   * nothing (`pathsOpened`, `urlsOpened`, `pathsShown`).
   */
  realOpen?: boolean;
  /**
   * Citations show their numbers, as every spec written before they hid by default expects
   * (#4155). False leaves the User's default: numbers hidden, a Citation's words open its card.
   */
  citationNumbers?: boolean;
}

/**
 * The window every spec runs in, the same on every machine, and a height that
 * fits the smallest screen the specs run on. The app opens no bigger than the
 * screen, and GitHub's macOS runners have a 1024 × 768 one (677px high once
 * the menu bar and the Dock are off it), where a window opened 1024 wide folds
 * the Mind's margins away. macOS lets a window be wider than its screen, but
 * not taller, so each launch sets this size and checks the page got it, and
 * says so if a screen is too short for it. It is the page's size, the window's
 * content: on Linux the window also holds the menu bar, above the page.
 *
 * It is wider than the app's default (1280): the assistant docked on the right
 * takes 328px (#253), and this leaves the card about the room a 1280px window
 * gave it before, so groups sit side by side and the Mind keeps its margins.
 */
export const WINDOW_SIZE = { width: 1600, height: 660 };

/** The default Output location in Chinese, as the system names Documents: 文稿 on macOS, 文档 elsewhere. */
export const DEFAULT_FOLDER_ZH = `${process.platform === "darwin" ? "文稿" : "文档"} › IncarnaMind`;

/**
 * The key that, held with an arrow, moves the caret a word at a time, and with
 * Shift too selects by word: Option on macOS, Ctrl on Windows and Linux.
 */
export const WORD_KEY = process.platform === "darwin" ? "Alt" : "Control";

/**
 * Launches the built app (`out/`) on the given data folder, with test hooks on
 * and the stand-in engines (`LaunchOptions.real` keeps some real), which need no download, in
 * a window of `WINDOW_SIZE` whatever the screen's. The data folder and the home folder must be
 * inside the system's temporary folder, or nothing starts.
 */
export async function launchApp(
  dataDir: string,
  {
    fakeChat = false,
    assistantPanel = false,
    ollama,
    ollamaApp,
    localServers,
    sentryDsn,
    usageData,
    examples = false,
    firstRunSetup = false,
    home,
    referenceLookup,
    sources,
    connectorDirectory,
    connectorRegistry,
    chatGpt,
    claude,
    claudeSignInMs,
    copilot,
    keepWindow = false,
    computerSound = "allowed",
    microphone = "allowed",
    permissionGuide,
    noAudioEngine = false,
    transcriber,
    scans,
    sharedWindow,
    scansAtOnce,
    modelDownloads,
    web,
    lookLimit,
    scriptedTasks = false,
    contradictionWatchDelayMs,
    sandboxed = false,
    sandboxNotice,
    update,
    real = [],
    jev,
    decisions,
    decisionsByDefault,
    calendars,
    systemCalendar,
    calendarSyncMs,
    ownAi,
    claudeInstaller,
    ownCodex,
    ownOpenCode,
    holdReading = false,
    extraEnv,
    extraArgs = [],
    trace = false,
    switches = [],
    systemColours = false,
    agentApps = [],
    realOpen = false,
    citationNumbers = true,
  }: LaunchOptions = {},
): Promise<RunningApp> {
  assertInTemporaryFolder("data folder", dataDir);
  if (home) assertInTemporaryFolder("home folder", home);
  for (const folder of agentApps) assertInTemporaryFolder("agents' apps folder", folder);
  const appHome = home ?? (await mkdtemp(join(tmpdir(), "incarnamind-home-")));
  const env = launchEnvironment({
    ...homeEnv(appHome),
    INCARNAMIND_DATA_DIR: dataDir,
    INCARNAMIND_TEST_HOOKS: "1",
    INCARNAMIND_TEST_NO_FOCUS: process.env.INCARNAMIND_TEST_NO_FOCUS === "1" ? "1" : undefined,
    INCARNAMIND_FAKE_CHAT: fakeChat ? "1" : undefined,
    ...standIns(real),
    INCARNAMIND_TEST_TRANSCRIBER_OPTIONS: transcriber && JSON.stringify(transcriber),
    OLLAMA_HOST: ollama,
    INCARNAMIND_TEST_OLLAMA_APP: ollamaApp,
    INCARNAMIND_TEST_LOCAL_SERVERS: localServers && JSON.stringify(localServers),
    INCARNAMIND_TEST_SANDBOX_NOTICE: sandboxNotice && "1",
    INCARNAMIND_TEST_UPDATE: update && JSON.stringify(update),
    ELECTRON_DISABLE_SANDBOX: sandboxNotice === "environment" ? "1" : undefined,
    INCARNAMIND_TEST_AUDIO: noAudioEngine ? "none" : "fake",
    INCARNAMIND_TEST_AUDIO_SYSTEM: computerSound,
    INCARNAMIND_TEST_AUDIO_MICROPHONE: microphone,
    INCARNAMIND_TEST_GUIDE: permissionGuide,
    INCARNAMIND_TEST_EXAMPLES: examples || firstRunSetup ? "1" : undefined,
    INCARNAMIND_TEST_FIRST_RUN_SETUP: firstRunSetup ? "1" : undefined,
    INCARNAMIND_TEST_SENTRY_DSN: sentryDsn,
    INCARNAMIND_TEST_POSTHOG_KEY: usageData && "test-project-key",
    INCARNAMIND_TEST_POSTHOG_HOST: usageData?.host,
    INCARNAMIND_TEST_TESTER_BUILD: usageData?.testerBuild ? "1" : undefined,
    INCARNAMIND_TEST_REFERENCE_LOOKUP: referenceLookup,
    INCARNAMIND_TEST_SOURCES: sources,
    INCARNAMIND_TEST_CONNECTOR_DIRECTORY: connectorDirectory,
    // Nowhere, unless a test serves one: a search in a test never reaches the real Registry.
    INCARNAMIND_TEST_CONNECTOR_REGISTRY: connectorRegistry ?? "http://127.0.0.1:9",
    INCARNAMIND_TEST_CHATGPT: chatGpt,
    INCARNAMIND_TEST_CLAUDE: claude,
    INCARNAMIND_TEST_CLAUDE_SIGN_IN_MS: claudeSignInMs ? String(claudeSignInMs) : undefined,
    INCARNAMIND_TEST_COPILOT: copilot,
    INCARNAMIND_TEST_JEV: jev,
    INCARNAMIND_TEST_DECISIONS: decisions,
    INCARNAMIND_TEST_DECISIONS_BY_DEFAULT:
      decisionsByDefault === undefined ? undefined : decisionsByDefault ? "1" : "0",
    INCARNAMIND_TEST_CALENDARS: calendars,
    INCARNAMIND_TEST_SYSTEM_CALENDAR: systemCalendar && JSON.stringify(systemCalendar),
    INCARNAMIND_TEST_CALENDAR_SYNC_MS: calendarSyncMs ? String(calendarSyncMs) : undefined,
    INCARNAMIND_TEST_SCANS: scans,
    INCARNAMIND_TEST_SHARED_WINDOW: sharedWindow,
    INCARNAMIND_TEST_SCANS_AT_ONCE: scansAtOnce ? String(scansAtOnce) : undefined,
    INCARNAMIND_TEST_MODEL_DOWNLOADS: modelDownloads && JSON.stringify(modelDownloads),
    INCARNAMIND_TEST_WEB: web ? String(web) : undefined,
    INCARNAMIND_TEST_LOOK_LIMIT: lookLimit ? String(lookLimit) : undefined,
    INCARNAMIND_TEST_TASKS: scriptedTasks ? "1" : undefined,
    INCARNAMIND_TEST_CONTRADICTION_DELAY_MS:
      contradictionWatchDelayMs === undefined ? undefined : String(contradictionWatchDelayMs),
    INCARNAMIND_TEST_AGENT_APPS: JSON.stringify(agentApps),
    INCARNAMIND_TEST_OWN_AI: ownAi,
    INCARNAMIND_TEST_CLAUDE_INSTALLER: claudeInstaller,
    INCARNAMIND_TEST_OWN_CODEX: ownCodex,
    INCARNAMIND_TEST_OWN_OPENCODE: ownOpenCode,
    INCARNAMIND_TEST_HOLD_READING: holdReading ? "1" : undefined,
    ...extraEnv,
  });

  const packaged = process.env.INCARNAMIND_PACKAGED_APP !== undefined;
  if (!packaged) assertTestBuild();
  const app = await electron.launch({
    ...(packaged && { executablePath: mainExecutable() }),
    args: [
      ...KEYCHAIN_ARGS,
      ...switches,
      ...(sandboxNotice === "switch" ? ["--no-sandbox"] : []),
      ...(packaged ? [] : [appDir]),
      ...APP_ARGS,
      ...(assistantPanel ? ["--incarnamind-test-assistant-panel"] : []),
      ...extraArgs,
    ],
    env,
    ...(systemColours && { colorScheme: null }),
    chromiumSandbox: sandboxed || sandboxNotice === "environment" || sandboxNotice === "on",
    ...(KEEP_ARTIFACTS && {
      recordVideo: { dir: test.info().outputPath("video", basename(dataDir)) },
    }),
  });
  if (KEEP_ARTIFACTS || trace) await keepOnClose(app, dataDir);
  openApps.set(app, dataDir);
  watchExit(app, dataDir);
  app.on("close", () => {
    openApps.delete(app);
    mainProcessIds.delete(app);
    if (!home) void rm(appHome, { recursive: true, force: true, maxRetries: 3 });
  });
  await paintNoFrameInPrintPage(app);
  mainProcessIds.set(app, await app.evaluate(() => process.pid));
  if (!realOpen) {
    await recordOpens(app);
    if (!(await opensRecorded(app)))
      throw new Error("The launched app could open this computer's apps.");
  }
  await assertPackagedMain(app);
  const window = await app.firstWindow();
  // With the setup offered, a fresh profile opens on it and any other on the app.
  await window
    .locator(
      firstRunSetup
        ? '[data-testid="first-run-setup"], [data-testid="plus-menu"]'
        : '[data-testid="plus-menu"]',
    )
    .first()
    .waitFor();
  await waitUntilLive(app, window);
  if (citationNumbers) {
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { citationNumbers: true },
      }),
    );
  }
  if (!keepWindow) {
    await resizeContent(app, window, WINDOW_SIZE.width, WINDOW_SIZE.height, {
      waitForHeight: true,
      message: `the window is ${WINDOW_SIZE.width} × ${WINDOW_SIZE.height}: is the screen too short for it?`,
    });
  }
  return { app, window };
}

/**
 * Nothing a launched app is asked to open reaches this computer (#3362): the app a file or a
 * link opens in, the browser and the file manager record what they were asked instead, for
 * `pathsOpened`, `urlsOpened` and `pathsShown`. Connecting Claude's app once handed it a test's
 * install file, which the User's own copy of Claude received.
 */
async function recordOpens(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const kept = globalThis as {
      pathsOpened?: string[];
      urlsOpened?: string[];
      pathsShown?: string[];
    };
    const opened: string[] = [];
    const urls: string[] = [];
    const shown: string[] = [];
    kept.pathsOpened = opened;
    kept.urlsOpened = urls;
    kept.pathsShown = shown;
    shell.openPath = Object.assign(
      async (path: string) => {
        opened.push(path);
        return "";
      },
      { recorded: true },
    );
    shell.openExternal = Object.assign(
      async (url: string) => {
        urls.push(url);
      },
      { recorded: true },
    );
    shell.showItemInFolder = Object.assign(
      (path: string) => {
        shown.push(path);
      },
      { recorded: true },
    );
  });
}

/** Whether the launched app's file manager, browser and file-opening all record instead of open. */
export const opensRecorded = (app: ElectronApplication) =>
  app.evaluate(({ shell }) =>
    [shell.openPath, shell.openExternal, shell.showItemInFolder].every(
      (open) => (open as { recorded?: boolean }).recorded === true,
    ),
  );

/**
 * Leaves the hidden print page as the app has it: never shown, it paints no frame, so nothing
 * that waits for one settles. Playwright's focus emulation, which it turns on in every page it
 * attaches to, has Chromium paint a page that isn't shown, and hid a print that never ended (#1455).
 */
async function paintNoFrameInPrintPage(app: ElectronApplication): Promise<void> {
  await app.context().addInitScript(() => {
    if (!location.pathname.endsWith("/print.html")) return;
    HTMLImageElement.prototype.decode = () => new Promise<void>(() => undefined);
    globalThis.requestAnimationFrame = () => 0;
  });
}

/**
 * The app is live: its core answers the page, and the page draws a frame after that. A launch
 * asks for a size only once it is: a size asked during a first start waits for a frame that
 * start hasn't drawn yet, and the resize's own wait then reports an app that isn't answering
 * (#432, #1741). A window that has gone rejects at once, which is the clear error; a slow one
 * is waited out here, where the app is, rather than inside the size check.
 */
async function waitUntilLive(app: ElectronApplication, window: Page): Promise<void> {
  const answered = window
    .evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.getSettings();
      await new Promise<void>((drawn) =>
        requestAnimationFrame(() => requestAnimationFrame(() => drawn())),
      );
    })
    .then(() => "live" as const);
  // A launch that gave up on the page must not also fail on this answer, when it comes.
  answered.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((settle) => {
    timer = setTimeout(() => settle("late"), LIVE_WAIT_MS);
  });
  try {
    if ((await Promise.race([answered, late])) === "late") {
      throw new Error(`the main process did not answer within ${LIVE_WAIT_MS / 1000} s`);
    }
  } catch (error) {
    const evidence = await keepWhatTheAppWasDoing(app);
    throw new Error(
      `The app did not come up: its window stopped before the core answered.${evidence}`,
      {
        cause: error,
      },
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Starts the scripted Task (`LaunchOptions.scriptedTasks`) in a Mind: for each
 * file it asks for approval, then writes the file into `folder`. Returns its id.
 */
export const startScriptedTask = (
  app: ElectronApplication,
  mindId: string,
  input: { folder: string; files: string[] },
) =>
  app.evaluate(
    (_electron, [mind, given]) =>
      (
        globalThis as unknown as {
          incarnamindScriptedTask: { start(mindId: string, input: unknown): string };
        }
      ).incarnamindScriptedTask.start(mind, given),
    [mindId, input] as const,
  );

export interface SentEvent {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
}

/** A stand-in for PostHog on this computer: it keeps every request it is sent. */
export async function startFakePostHog() {
  const requests: { path: string; events: SentEvent[] }[] = [];
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const text = (
      request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body
    ).toString();
    let events: SentEvent[] = [];
    try {
      events = (JSON.parse(text) as { batch?: SentEvent[] }).batch ?? [];
    } catch {
      // Not a batch: recorded with no events, and the test fails on its path.
    }
    requests.push({ path: request.url ?? "", events });
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    host: `http://127.0.0.1:${port}`,
    requests,
    events: () => requests.flatMap((each) => each.events),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * Returns once everything the app captured for usage data so far has reached
 * the server `LaunchOptions.usageData` names, so a test can say nothing else
 * did without waiting a while for it.
 */
export const flushUsageData = (app: ElectronApplication) =>
  app.evaluate(async () => {
    const hooks = (globalThis as { incarnamindUsageData?: { flush(): Promise<void> } })
      .incarnamindUsageData;
    if (!hooks)
      throw new Error("Launch with `usageData`: only then has the app a usage data sender.");
    await hooks.flush();
  });

export async function panelOf(app: ElectronApplication): Promise<Page> {
  const find = () => app.windows().find((page) => page.url().includes("meetingPanel.html"));
  await expect.poll(() => find() !== undefined, { timeout: 15_000 }).toBe(true);
  const page = find();
  if (!page) throw new Error("The floating panel didn't open.");
  await page.getByTestId("meeting-panel").waitFor();
  return page;
}

/** A quote line or moment line under a help suggestion's line, as the User sees it (#2847). */
export interface QuoteLineShown {
  state: string;
  words: string;
  numbers: string[];
  found: boolean;
}

/**
 * The quote lines under a help suggestion's lines once its reply has ended (#2847), each checked
 * against what the core recorded: a ✓ only beside words the app found word for word, a Citation's
 * quote it drew or a plain moment's words found in the cited place, and never in a line the model
 * wrote. Returns each line, in order.
 */
export async function expectQuoteLines(
  window: Page,
  suggestion: Locator,
): Promise<QuoteLineShown[]> {
  await expect(suggestion).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  const help = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const live = (await bridge.listMeetings()).find(
      (meeting) => meeting.status === "recording" || meeting.status === "paused",
    );
    return live?.help ?? null;
  });
  if (!help) throw new Error("The meeting has no help reply.");
  const citations = await window.evaluate(async ({ conversationId, answerId }) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const { messages } = await bridge.getConversation(conversationId);
    const answer = messages.find((message) => message.id === answerId);
    if (answer?.kind !== "answer") return [];
    return answer.citations.map(({ quote, check, checkReason, quotedWordsFound, cells }) => ({
      quote,
      check,
      checkReason,
      quotedWordsFound: quotedWordsFound ?? [],
      cells: cells ?? null,
    }));
  }, help);
  await expect(
    suggestion.locator(
      ["help-option-say", "help-option-note", "help-option-effect"]
        .map((id) => `[data-testid="${id}"] [data-testid="help-quote-found"]`)
        .join(", "),
    ),
  ).toHaveCount(0);
  const rows = suggestion.locator('[data-testid="help-quote"], [data-testid="help-moment"]');
  const shown: QuoteLineShown[] = [];
  for (let index = 0; index < (await rows.count()); index++) {
    const row = rows.nth(index);
    const words = (await row.locator(".help-quote-words, .help-quote-said").allTextContents())
      .join("")
      .trim();
    const found = (await row.getByTestId("help-quote-found").count()) > 0;
    if (found) {
      await expect(row.getByTestId("help-quote-found")).toBeVisible();
      const untimed = words.replace(/^\d{1,2}:\d{2}(?::\d{2})?\s*/, "");
      const bare = untimed.replace(/^“|”$/gu, "");
      expect(
        citations.some((citation) => {
          const shownFound = quoteState(citation, "done") === "found";
          return (
            (shownFound && fittedQuote(citation.quote).text === bare) ||
            momentFound(bare, { quotedWordsFound: citation.quotedWordsFound }) ||
            (shownFound && citation.cells !== null && cellsText(citation.cells) === untimed)
          );
        }),
        `a ✓ beside "${bare}", which no Citation's found words are`,
      ).toBe(true);
    }
    shown.push({
      state: (await row.getAttribute("data-state")) ?? "",
      words,
      numbers: await row.getByTestId("help-quote-number").allTextContents(),
      found,
    });
  }
  return shown;
}

/** Presses a prompt of the call-help panel's ask bar: in the bar, or under More…, which the press closes. */
export async function pressHelpPrompt(panel: Page, name: string): Promise<void> {
  const inTheBar = panel
    .getByTestId("ask-bar")
    .getByTestId("help-prompt")
    .filter({ hasText: name });
  if ((await inTheBar.count()) > 0) {
    await pointAndClick(panel, inTheBar);
    return;
  }
  await pointAndClick(panel, panel.getByTestId("help-more"));
  await pointAndClick(
    panel,
    panel.getByTestId("help-more-list").getByTestId("help-prompt").filter({ hasText: name }),
  );
}

/** Presses a call-help prompt and waits for its reply to end: the reply under its heading. */
export async function pressHelp(panel: Page, name: string): Promise<Locator> {
  await pressHelpPrompt(panel, name);
  const suggestion = panel.getByTestId("help-suggestion").last();
  await expect(suggestion).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  await expect(suggestion.getByTestId("help-heading")).toContainText(name);
  return suggestion;
}

/**
 * The Transcript sheet's foot holds every control of the recording on one row, inside the sheet,
 * none of its words cut (#3762): while it records, Pause my mic, Pause or Resume, Mark, Shared
 * screen, Call help and ⋯; after Stop, Resume and Review speakers.
 */
export async function expectSheetFootOneRow(sheet: Locator): Promise<void> {
  await expect
    .poll(() =>
      sheet.evaluate((element) => {
        const foot = element.querySelector<HTMLElement>('[data-testid="meeting-sheet-foot"]');
        if (!foot) throw new Error("The sheet has no foot.");
        const shown = (id: string) => {
          const found = foot.querySelector<HTMLElement>(`[data-testid="${id}"]`);
          return found !== null && found.offsetParent !== null;
        };
        const frame = foot.getBoundingClientRect();
        const sheetBox = element.getBoundingClientRect();
        const seen = [...foot.children].filter(
          (each): each is HTMLElement =>
            each instanceof HTMLElement &&
            each.offsetParent !== null &&
            each.getBoundingClientRect().width > 0,
        );
        const middle = (each: Element) => {
          const box = each.getBoundingClientRect();
          return box.top + box.height / 2;
        };
        const buttons = [...foot.querySelectorAll<HTMLElement>("button")].filter(
          (each) => each.offsetParent !== null,
        );
        const live = element.hasAttribute("data-live");
        return {
          oneRow: seen.every(
            (each) =>
              Math.abs(middle(each) - middle(foot)) < 2 &&
              each.getBoundingClientRect().right <= frame.right + 1,
          ),
          kept: live
            ? [
                "meeting-sheet-mic",
                "meeting-sheet-mark",
                "meeting-sheet-screen",
                "meeting-call-help",
                "meeting-sheet-more",
              ].every(shown) &&
              (shown("meeting-sheet-pause") || shown("meeting-sheet-resume"))
            : ["meeting-sheet-resume-meeting", "meeting-sheet-review-speakers"].every(shown),
          fits: foot.scrollWidth <= foot.clientWidth + 1 && frame.right <= sheetBox.right + 1,
          cut: buttons.some((button) =>
            [button, ...button.querySelectorAll("span")].some(
              (each) => each.scrollWidth > each.clientWidth + 1,
            ),
          ),
        };
      }),
    )
    .toEqual({ oneRow: true, kept: true, fits: true, cut: false });
}

export const panelOpen = (app: ElectronApplication) =>
  app.windows().some((page) => !page.isClosed() && page.url().includes("meetingPanel.html"));

export const focusMainWindow = (app: ElectronApplication, focused: boolean) =>
  app.evaluate((_electron, front) => {
    (
      globalThis as unknown as { incarnamindMainFocused(focused: boolean): void }
    ).incarnamindMainFocused(front);
  }, focused);

export const heldGlobalKeys = (app: ElectronApplication, keys: string) =>
  app.evaluate(({ globalShortcut }, asked) => globalShortcut.isRegistered(asked), keys);

/**
 * Gives Windows and Linux the keys macOS holds by default (⌃⌥1–7, H and M), which they ship
 * without, and then `chosen` over them on every system: a spec that presses the meeting's
 * shortcuts sets them first, as Settings › Meetings does. macOS keeps its own where `chosen`
 * says nothing.
 */
export async function setMeetingKeys(window: Page, chosen: HelpKeys = {}): Promise<void> {
  const keys: HelpKeys = {};
  if (process.platform !== "darwin") {
    for (const shortcut of HELP_SHORTCUTS) keys[shortcut] = defaultHelpKeys(shortcut, true) ?? "";
  }
  Object.assign(keys, chosen);
  if (Object.keys(keys).length === 0) return;
  await window.evaluate(async (all) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { meetingHelpKeys: all } });
  }, keys);
}

export const pressHeldKeys = (app: ElectronApplication, kind: string) =>
  app.evaluate((_electron, pressed) => {
    (
      globalThis as unknown as { incarnamindPressHelpKeys(kind: string): void }
    ).incarnamindPressHelpKeys(pressed);
  }, kind);

/**
 * Stands in for the system's notifications: each one shown is recorded
 * instead (`notificationsShown`, `clickNotification`). Notifications made
 * before this aren't.
 */
export const recordNotifications = (app: ElectronApplication) =>
  app.evaluate(({ Notification }) => {
    const shown: { title: string; body: string }[] = [];
    const held: Electron.Notification[] = [];
    Object.assign(globalThis, { notificationsShown: shown, notificationsHeld: held });
    Notification.isSupported = () => true;
    Notification.prototype.show = function show(this: Electron.Notification) {
      shown.push({ title: this.title, body: this.body });
      held.push(this);
    };
  });

/** Clicks the notification recorded `index`th, as the User would in the system's list. */
export const clickNotification = (app: ElectronApplication, index: number) =>
  app.evaluate((_electron, at) => {
    const held = (globalThis as { notificationsHeld?: Electron.Notification[] }).notificationsHeld;
    const notification = held?.[at];
    if (!notification) throw new Error(`No notification ${at} was shown.`);
    notification.emit("click");
  }, index);

export const notificationsShown = (app: ElectronApplication) =>
  app.evaluate(
    () =>
      (globalThis as { notificationsShown?: { title: string; body: string }[] })
        .notificationsShown ?? [],
  );

/**
 * The call apps holding the microphone now, as the system would say, to the fake call watcher of
 * an app launched with `extraEnv: { INCARNAMIND_TEST_CALLS: "1" }`.
 */
export const callsUseMicrophone = (app: ElectronApplication, apps: string[]) =>
  app.evaluate((_electron, given) => {
    const calls = (globalThis as { incarnamindFakeCalls?: FakeCalls }).incarnamindFakeCalls;
    if (!calls) throw new Error("The app isn't watching calls with the fake.");
    calls.use(given);
  }, apps);

/** The background's notifications of an offer to take notes or a call's end, as shown now. */
export const offerNotifications = (app: ElectronApplication) =>
  app.evaluate(
    () =>
      (
        globalThis as { incarnamindBackground?: BackgroundTestHooks }
      ).incarnamindBackground?.notifications() ?? [],
  );

/** Clicks the background's notification of an offer or a call's end: its body, or its `action`th button. */
export const pressOfferNotification = (
  app: ElectronApplication,
  kind: "offer" | "ending",
  action?: number,
) =>
  app.evaluate(
    (_electron, [which, button]) => {
      const hooks = (globalThis as { incarnamindBackground?: BackgroundTestHooks })
        .incarnamindBackground;
      if (!hooks) throw new Error("The app's background has no test hooks.");
      hooks.clickNotification(which, button ?? undefined);
    },
    [kind, action ?? null] as const,
  );

/** The ids of the tray's menu items as it would open now: none while the tray isn't shown. */
export const trayItemIds = (app: ElectronApplication) =>
  app.evaluate(() => {
    const tray = (
      globalThis as { incarnamindBackground?: BackgroundTestHooks }
    ).incarnamindBackground?.tray();
    return tray?.shown ? tray.items.flatMap((item) => (item.id ? [item.id] : [])) : [];
  });

/** Chooses the tray menu's item `id`, as the User would. */
export const clickTrayItem = (app: ElectronApplication, id: string) =>
  app.evaluate((_electron, item) => {
    const hooks = (globalThis as { incarnamindBackground?: BackgroundTestHooks })
      .incarnamindBackground;
    if (!hooks) throw new Error("The app's background has no test hooks.");
    hooks.clickTray(item);
  }, id);

/** Gives the system calendar's fake these events, and has the core read its calendars again. */
export async function syncCalendarEvents(
  app: ElectronApplication,
  window: Page,
  events: SystemCalendarEvent[],
): Promise<void> {
  await app.evaluate((_electron, upcoming) => {
    const fake = (globalThis as { incarnamindFakeCalendar?: FakeSystemCalendar })
      .incarnamindFakeCalendar;
    if (!fake) throw new Error("The app has no fake calendar.");
    fake.fixture.events = upcoming;
  }, events);
  await (await coreOf(window)).evaluate((core) => core.syncCalendars());
}

/** Force-quits the app as a crash would: its process killed, nothing saved on the way out. */
export async function forceQuit(app: ElectronApplication): Promise<void> {
  const pid = mainProcessIds.get(app);
  if (!openApps.has(app) || pid === undefined)
    throw new Error("The app was not launched by this test or has already closed.");
  closeAsked.add(app);
  const closed = new Promise<void>((resolve) => app.once("close", () => resolve()));
  process.kill(pid, "SIGKILL");
  await closed;
}

/** Chooses an editing command, as the application menu has it now. */
export const clickEditItem = (
  app: ElectronApplication,
  id: "edit.undo" | "edit.redo" | "edit.selectAll",
) =>
  app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`No menu item ${itemId}.`);
    item.click();
  }, id);

/** The Edit menu's Undo or Redo, as the application menu has it now. */
export const editItem = (app: ElectronApplication, id: "edit.undo" | "edit.redo") =>
  app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return item ? { label: item.label, enabled: item.enabled } : null;
  }, id);

/**
 * "New note" from the sidebar header's "+" menu, the one place to add: a Mind
 * in no Folder. Returns once its first line has the cursor: keys a test
 * presses a millisecond apart can outrun the editor while frames are busy.
 * That line starts as an empty title; unless `title`, Backspace makes
 * it body text, as for someone who writes without one.
 */
export async function newMind(
  window: Page,
  { title = false }: { title?: boolean } = {},
): Promise<void> {
  const before = await (await coreOf(window)).evaluate(async (core) =>
    (await core.listMinds()).map((mind) => mind.id),
  );
  const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
  if ((await hidden.count()) > 0) {
    await window.getByTestId("sidebar-toggle").click();
    await expect(hidden).toHaveCount(0);
  }
  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-new-mind").click();
  await motionSettled(window);
  // Until the new Mind's text has the cursor, keys and names go to the Mind open before it.
  await expect
    .poll(async () => {
      const id = await window.evaluate(
        () =>
          document.activeElement
            ?.closest('[data-testid="mind-pane"]')
            ?.getAttribute("data-mind-id") ?? null,
      );
      return id !== null && !before.includes(id);
    })
    .toBe(true);
  if (title) return;
  const first = frontMind(window).locator(".mind-editor > :first-child");
  await expect(first).toHaveJSProperty("tagName", "H1");
  await window.keyboard.press("Backspace");
  await expect(first).toHaveJSProperty("tagName", "P");
}

/** Makes a Mind with ⌘T and types into it with nothing in between, as a fast typist's hands do (#2000). */
export async function newMindAndType(window: Page, typed: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+t");
  await window.keyboard.type(typed);
}

/** Runs a command from ⌘K by its label, as the User types and clicks it. */
export async function runFromPalette(window: Page, label: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(label);
  const item = window.getByTestId("palette-item").filter({ hasText: label }).first();
  await expect(item).toBeVisible();
  await item.click();
}

/** Runs a command from ⌘K by its id, once ⌘K lists it under its label, as the User types and clicks it. */
export async function runCommand(window: Page, id: string, label: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(label);
  const item = window.getByTestId("palette").locator(`[data-key="command:${id}"]`);
  await expect(item).toContainText(label);
  await pointAndClick(window, item);
}

/** How many times ⌘K lists the command, once its words are typed (0 or 1); then Esc closes it. */
export async function paletteOffers(window: Page, id: string, words: string): Promise<number> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(`>${words}`);
  const palette = window.getByTestId("palette");
  await expect(
    palette.locator('[data-testid="palette-item"], [data-testid="palette-empty"]').first(),
  ).toBeVisible();
  const count = await palette.locator(`[data-key="command:${id}"]`).count();
  await window.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  return count;
}

/** Shows All filtered to a Folder, by its name, as a Folder's Open does (#4169). */
export async function openFolderInLibrary(window: Page, name: string): Promise<void> {
  await openFolderInAll(window, name);
}

/**
 * Opens a Folder's form (its name, description and evidence choice) under its line in All, from
 * its ⋯: "Edit Description…".
 */
export async function editFolderInLibrary(window: Page, name: string): Promise<Locator> {
  await openFolderInAll(window, name);
  await fromFolderMenu(window, "folder.editDescription");
  const form = allPage(window).getByTestId("folder-form");
  await expect(form).toBeVisible();
  return form;
}

/** Waits until a Linked folder is linked: the core lists it, with its Folder. */
export async function showSourceLocations(window: Page): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(
          async () =>
            (
              await (
                globalThis as unknown as { incarnamind: CoreBridge }
              ).incarnamind.listLinkedFolders()
            ).length,
        ),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
}

/**
 * Puts a Tag on a Document through the core, each by its name (a Document's start will do): the
 * sidebar's Tags section lists the Tags in use.
 */
export async function tagDocument(window: Page, documentName: string, tagName: string) {
  await window.evaluate(
    async (wanted) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const tag = (await core.listTags()).find((each) => each.name === wanted.tag);
      const document = (await core.listDocuments()).find((each) =>
        each.name.startsWith(wanted.document),
      );
      if (!tag || !document)
        throw new Error(`No Tag ${wanted.tag} or Document ${wanted.document}.`);
      await core.addTagToDocuments([document.id], tag.id);
    },
    { document: documentName, tag: tagName },
  );
}

/**
 * Makes a Tag and puts it on a Document of the User's own (the first one, or one by name): the
 * footer names Tags only once one exists (#1942).
 */
export async function makeTagOnDocument(
  window: Page,
  documentName?: string,
  tagName = "Files",
): Promise<void> {
  // The named Document, not just any: the example's are there before the one just added (#1741).
  await expect
    .poll(() =>
      window.evaluate(
        async (wanted: string | undefined) =>
          (
            await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments()
          ).filter((each) => !wanted || each.name.startsWith(wanted)).length,
        documentName,
      ),
    )
    .toBeGreaterThan(0);
  await window.evaluate(
    async (wanted: { document?: string; tag: string }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const documents = await core.listDocuments();
      const named = wanted.document;
      const document = named ? documents.find((each) => each.name.startsWith(named)) : documents[0];
      if (!document) throw new Error("No Document to tag.");
      const tag = await core.createTag({ name: wanted.tag, description: "" });
      await core.addTagToDocuments([document.id], tag.id);
    },
    { document: documentName, tag: tagName },
  );
}

/** Manage Tags, from ⌘K, in the interface's language. */
export async function openManageTags(window: Page, language: "en" | "zh-CN" = "en"): Promise<void> {
  const label = translate(language, "tags.menu.manage");
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(label.replace(/…$/, ""));
  const item = window.getByTestId("palette-item").filter({ hasText: label }).first();
  await pointAt(window, item);
  await item.click();
  await expect(window.getByTestId("tags-dialog")).toBeVisible();
}

/**
 * First run asks for no model (#103): the setup shows in the composer at the first own Question,
 * so there is nothing to dismiss. Kept so a spec says where the old dialog used to be.
 */
export async function dismissChatSetup(window: Page): Promise<void> {
  await expect(window.getByTestId("chat-setup")).toHaveCount(0);
}

/**
 * An Ollama server that lists models, for the model chip's menu, after
 * `delayMs` as a slow provider does. It answers nothing else.
 */
export async function ollamaListing(models: string[], { delayMs = 0 }: { delayMs?: number } = {}) {
  const server: Server = createServer((request, response) => {
    request.resume();
    if (request.url === "/api/tags") {
      setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ models: models.map((name) => ({ name, model: name })) }));
      }, delayMs);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

/**
 * Ollama, with "fake-model", which the app asks where the model runs before
 * each Question is asked. While held, it answers only once released, as an
 * Ollama busy loading a model does: the Question waits on it, on its way.
 * In the cloud, it says the model runs on ollama.com.
 */
export async function busyOllama() {
  const waiting: (() => void)[] = [];
  let holding = false;
  let cloud = false;
  let tags = 0;
  const server: Server = createServer((request, response) => {
    request.resume();
    if (request.url !== "/api/tags") {
      response.writeHead(404);
      response.end();
      return;
    }
    tags += 1;
    const listing = {
      name: "fake-model",
      model: "fake-model",
      // What the app learnt of a model is kept by its digest.
      digest: cloud ? "in-the-cloud" : "on-this-computer",
      ...(cloud && { remote_host: "https://ollama.com:443" }),
    };
    const answer = () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ models: [listing] }));
    };
    if (holding) waiting.push(answer);
    else answer();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get tags() {
      return tags;
    },
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      for (const answer of waiting.splice(0)) answer();
    },
    inTheCloud(on: boolean) {
      cloud = on;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** A key as a real one is shaped, for a stand-in provider: never a real key. */
export const ANTHROPIC_KEY = "sk-ant-api03-a-test-key-for-first-run";

/**
 * Sets up a local chat model (Ollama's, so nothing needs consent), through the
 * core's bridge as the setup screen would. With `fakeChat`, the scripted model answers.
 */
export async function useLocalChatModel(window: Page, modelId = "fake-model"): Promise<void> {
  await window.evaluate(async (model) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({ kind: "ollama", modelId: model });
  }, modelId);
}

/**
 * A chat model saved through the core, as no chat model is added in the interface (#3767) (a key
 * kept in plain text where this computer has no keychain); its provider's id.
 */
export async function saveProvider(window: Page, input: SaveChatProviderInput): Promise<string> {
  if (input.apiKey !== undefined) await acceptPlainTextKeys(window);
  return window.evaluate(
    async (saved) =>
      (
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.saveChatProvider(
          saved,
        )
      ).id,
    input,
  );
}

/** Settings › AI with the row of the saved provider `providerId` pressed. The dialog. */
export async function openProviderRow(window: Page, providerId: string): Promise<Locator> {
  const settings = await openSettings(window, "ai");
  await settings.locator(`[data-testid="provider-row"][data-provider-id="${providerId}"]`).click();
  return settings;
}

/** Organize plans with the first chat model set up, the scripted one with `fakeChat`, and sorts nothing by itself. */
export async function organizeWithChatModel(window: Page, modelId = "fake-model"): Promise<void> {
  await window.evaluate(async (model) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [provider] = await bridge.listChatProviders();
    if (!provider) throw new Error("No AI model was set up.");
    const { settings } = await bridge.getLibrary();
    await bridge.saveLibrarySettings({
      ...settings,
      classifier: { kind: "chat", choice: { providerId: provider.id, modelId: model } },
      automatic: false,
    });
  }, modelId);
}

/**
 * Turns embeddings on with the built-in model (the smoke tests' fake), through
 * the core's bridge as Settings would: they are off by default.
 */
export async function turnOnEmbeddings(window: Page): Promise<void> {
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveEmbeddingProvider({ kind: "built-in" });
  });
}

/**
 * A model billed per token, whose requests the cost meter counts, with the checks allowed to use it.
 * A monthly cap is set, so a run under a dollar still shows its estimate (#1941); a test that
 * needs the price line from the amount alone sets none.
 */
export async function useCloudChatModel(
  window: Page,
  { modelId = "claude-haiku-5-5", cap = true }: { modelId?: string; cap?: boolean } = {},
) {
  await window.evaluate(
    async ({ modelId, cap }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const provider = await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-test",
        modelId,
      });
      if (provider.service) {
        for (const flow of ["chat", "tagging", "checks"] as const) {
          await core.allowDataFlow(flow, provider.service.id);
        }
      }
      if (cap) await core.updateSettings({ user: { monthlyCap: { amount: 20, currency: "USD" } } });
    },
    { modelId, cap },
  );
}

/**
 * Tags that wait for a model they can use, which the sidebar's footer says: a cloud model, its
 * tagging allowed and switched on, refused by Local mode. With no model there is no such line
 * (#3767).
 */
export async function taggingWaitsForAModel(window: Page): Promise<void> {
  await acceptPlainTextKeys(window);
  await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (provider.service) await core.allowDataFlow("tagging", provider.service.id);
    await core.setLocalOnly(true);
    await core.saveLibrarySettings({
      ...(await core.getLibrary()).settings,
      automatic: true,
      turnOn: true,
    });
  });
}

/**
 * Keys are kept with the system's keyring. On Linux with none running, as on
 * CI's Linux runner, the User first accepts storing them in plain text, once
 * on this computer. With `form`, accepts it as the User does, in the notice a
 * form that saves a key shows ("No keyring is running"); without, through the
 * core's bridge, as that notice does. With a keyring there's nothing to accept.
 */
export async function acceptPlainTextKeys(window: Page, form?: Locator): Promise<void> {
  const { protection, plainTextAccepted } = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getSecretStorage(),
  );
  if (protection !== "plain-text" || plainTextAccepted) return;
  if (!form) {
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.acceptPlainTextSecretStorage();
    });
    return;
  }
  const notice = form.getByTestId("plain-text-secrets");
  await notice.getByRole("checkbox").click();
  // Accepted, the key can be saved, and the notice goes.
  await expect(notice).toBeHidden();
}

/** The pages in Settings' list. */
export type SettingsPage = "general" | "ai" | "meetings" | "connectors" | "skills" | "privacy";

/** Opens Settings from the sidebar, then one of the pages in its list. Returns the dialog. */
export async function openSettings(window: Page, page: SettingsPage): Promise<Locator> {
  const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
  if ((await hidden.count()) > 0) {
    await window.getByTestId("sidebar-toggle").click();
    await expect(hidden).toHaveCount(0);
  }
  await window
    .getByTestId("sidebar-footer")
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  return showSettingsPage(window, page);
}

/** In open Settings, shows one of the pages in its list. Returns the dialog. */
export async function showSettingsPage(window: Page, page: SettingsPage): Promise<Locator> {
  const settings = window.getByTestId("settings");
  await settings.getByTestId(`settings-nav-${page}`).click();
  await expect(settings).toHaveAttribute("data-page", page);
  return settings;
}

/**
 * In Settings › AI, the agents to connect: unfolded with "Connect an agent…" or "Connect another
 * agent…" when anything is set up already, open as it is when nothing is.
 */
/**
 * Puts Claude Code on the computer in `home`, where its native installer puts it, so Settings › AI
 * lists it to connect rather than offering to install it.
 */
export async function claudeCodeInHome(home: string): Promise<void> {
  const folder = join(home, ".local", "bin");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
    { mode: 0o755 },
  );
}

/**
 * A Folder, "Kestrel Bay", holding one report from `sources`, with Claude Code connected to it and
 * let propose changes, as a Note's conversation uses it.
 */
export async function connectClaudeCode(
  window: Page,
  sources: string,
): Promise<{ folderId: string; pairingId: string; launch: AgentLaunch }> {
  const report = join(sources, "Annual report 2025.md");
  await writeFile(
    report,
    "# Annual report 2025\n\nIn 2025 the harbour handled 1,240 ship calls.\n",
  );
  const made = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    const claude = await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return { folderId: folder.id, pairingId: claude.pairing.id, launch: claude.launch };
  }, report);
  await expectReadyDocuments(window, 1);
  return made;
}

/** Opens a Note from "Kestrel Bay" in All, as `connectClaudeCode` makes it. */
export async function openKestrelNote(window: Page, mindId: string): Promise<void> {
  await openFolderInAll(window, "Kestrel Bay");
  await pointAndClick(window, allItemByKey(window, `mind:${mindId}`).getByTestId("all-open"));
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

/** The input at the foot of the Note in front. */
export const noteAskBox = (window: Page): Locator =>
  window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]');

/** Types a request into the input at the front Note's foot and sends it. */
export async function askInNote(
  window: Page,
  words: string,
): Promise<{ box: Locator; input: Locator }> {
  const box = noteAskBox(window);
  const input = box.getByTestId("note-ask-input");
  await pointAndClick(window, input);
  await window.keyboard.type(words);
  await window.keyboard.press("Enter");
  return { box, input };
}

/**
 * The agents Settings › AI lists to connect: every agent and Other agent, Claude Code aside while
 * it stands as its own install row (#3767).
 */
export async function expectEveryAgentListed(settings: Locator, list: Locator): Promise<void> {
  await expect(settings.getByTestId("claude-code-install-offer")).toBeVisible();
  const listed = await list
    .getByTestId("agent-client")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-client")));
  expect([...listed].sort()).toEqual(
    AGENT_CLIENT_DEFINITIONS.map((each) => each.id)
      .filter((id) => id !== "claude-code" && id !== "custom-acp")
      .sort(),
  );
}

export async function agentsToConnect(settings: Locator): Promise<Locator> {
  const list = settings.getByTestId("agents-list");
  const unfold = settings.getByTestId("agents-connect-another");
  await expect(list.or(unfold)).toBeVisible();
  if (await unfold.isVisible()) await unfold.click();
  await expect(list).toBeVisible();
  return list;
}

/**
 * Opens the Connect dialog for `client` from Settings › AI: for a found CLI program, ticks it and
 * opens the optional "Also use IncarnaMind from <program> itself" setup; otherwise clicks Connect
 * in the list.
 */
export async function openAgentConnectDialog(settings: Locator, client: string): Promise<void> {
  const program = settings.locator(`[data-testid="agent-program"][data-client="${client}"]`);
  const list = settings.getByTestId("agents-list");
  const unfold = settings.getByTestId("agents-connect-another");
  await expect(program.or(list).or(unfold).first()).toBeVisible();
  if (!(await program.isVisible()) && (await unfold.isVisible())) {
    await unfold.click();
    await expect(program.or(list).first()).toBeVisible();
  }
  if (await program.isVisible()) {
    if ((await program.getAttribute("data-ticked")) !== "true") {
      await program.getByTestId("agent-program-toggle").click();
      await expect(program).toHaveAttribute("data-ticked", "true");
    }
    const panel = program.getByTestId("agent-external-panel");
    if (!(await panel.isVisible())) {
      await program.getByTestId("agent-external-toggle").click();
      await expect(panel).toBeVisible();
    }
    await program.getByTestId("agent-external-setup").click();
    return;
  }
  await (await agentsToConnect(settings))
    .locator(`[data-client="${client}"]`)
    .getByTestId("agent-connect")
    .click();
}

/**
 * From Settings › AI's list, opens "Add a key…" under Accounts and keys and returns its sheet: the
 * keys for jobs other than a chat model, which is not added in IncarnaMind (#3767).
 */
export async function openAddSheet(settings: Locator): Promise<Locator> {
  await expect(settings.getByTestId("ai-limits")).toBeVisible();
  await settings.getByTestId("models-add-provider").click();
  const sheet = settings.getByTestId("ai-add-sheet");
  await expect(sheet).toBeVisible();
  return sheet;
}

/**
 * In Settings › AI, opens "Add a key…" and chooses `entry` (#2835): a directory key such as
 * "transcription:soniox". The sheet closes on the choice.
 */
export async function openDirectoryEntry(settings: Locator, entry: string): Promise<void> {
  const sheet = await openAddSheet(settings);
  await sheet
    .locator(entry.includes(":") ? `[data-entry="${entry}"]` : `[data-catalog-id="${entry}"]`)
    .first()
    .click();
  await expect(sheet).toBeHidden();
}

/** Settings › AI's Organize and Tags row (#2835). */
export function organizeRow(settings: Locator): { picker: Locator } {
  const jobs = settings.getByTestId("ai-jobs");
  return {
    picker: jobs.getByTestId("models-sorting"),
  };
}

/** Closes Settings with its close button. */
export async function closeSettings(window: Page): Promise<void> {
  const settings = window.getByTestId("settings");
  await settings.getByRole("button", { name: "Close Settings" }).click();
  await expect(settings).toBeHidden();
}

/**
 * The + menu's "Record a meeting", with Start recording on the first device sheet.
 */
export async function recordMeeting(window: Page): Promise<Locator> {
  const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
  if ((await hidden.count()) > 0) {
    await window.getByTestId("sidebar-toggle").click();
    await expect(hidden).toHaveCount(0);
  }
  const plus = window.getByTestId("plus-menu");
  await plus.hover();
  await plus.click();
  await window.getByTestId("plus-record-meeting").click();
  await confirmFirstRecording(window);
  const control = window.getByTestId("meeting-foot");
  await expect(control).toHaveAttribute("data-status", "recording");
  return control;
}

export async function confirmFirstRecording(window: Page): Promise<void> {
  const start = window.getByTestId("first-recording-start");
  const recording = window.locator('[data-testid="meeting-foot"][data-status="recording"]');
  await expect(start.or(recording).first()).toBeVisible();
  if (await start.isVisible()) await pointAndClick(window, start);
}

/** The meeting's Transcript sheet, raised from its control's chevron (#3762). */
export async function openMeetingSheet(window: Page): Promise<Locator> {
  const sheet = window.getByTestId("meeting-sheet");
  if (await sheet.isVisible()) return sheet;
  // A press on the chevron once left the sheet down on Windows (#1741): what the press reached and
  // whether the chevron ever said the sheet was up are kept for the next time.
  await window.evaluate(() => {
    const kept = globalThis as unknown as { sheetPress?: string[] };
    if (kept.sheetPress) kept.sheetPress.length = 0;
    else kept.sheetPress = [];
    const seen = kept.sheetPress;
    const start = performance.now();
    const at = () => Math.round(performance.now() - start);
    const named = (node: EventTarget | null) =>
      node instanceof Element
        ? (node.closest("[data-testid]")?.getAttribute("data-testid") ?? node.tagName)
        : String(node);
    const press = (event: Event) => {
      const { clientX, clientY } = event as MouseEvent;
      seen.push(`${at()} ms ${event.type} on ${named(event.target)} at ${clientX},${clientY}`);
    };
    for (const type of ["pointerdown", "pointerup", "click"]) {
      document.addEventListener(type, press, { capture: true, once: true });
    }
    const chevron = new MutationObserver((changes) => {
      for (const { target } of changes) {
        if (named(target) !== "meeting-foot-transcript") continue;
        const value = (target as Element).getAttribute("aria-expanded");
        seen.push(`${at()} ms the chevron's aria-expanded=${value}`);
      }
    });
    chevron.observe(document.body, {
      attributes: true,
      attributeFilter: ["aria-expanded"],
      subtree: true,
    });
    setTimeout(() => chevron.disconnect(), 10_000);
  });
  await pointAndClick(window, window.getByTestId("meeting-foot-transcript"));
  try {
    await expect(sheet).toBeVisible();
  } catch (error) {
    const seen = await window.evaluate(
      () => (globalThis as unknown as { sheetPress?: string[] }).sheetPress ?? [],
    );
    console.log(`The press on the Transcript's chevron:\n${seen.join("\n")}`);
    await test.info().attach("transcript chevron press", {
      body: seen.join("\n"),
      contentType: "text/plain",
    });
    throw error;
  }
  return sheet;
}

/** Stop at the meeting's control: the control stays, saying Transcript (#3762). */
export async function stopMeeting(window: Page): Promise<Locator> {
  const control = window.getByTestId("meeting-foot");
  await pointAndClick(window, control.getByTestId("meeting-foot-stop"));
  await expect(control).toHaveAttribute("data-status", "stopped");
  return control;
}

/** The Transcript sheet with its recording details shown: the audio's line too, once not recording. */
export async function openMeetingDetails(window: Page): Promise<Locator> {
  const sheet = await openMeetingSheet(window);
  const toggle = sheet.getByTestId("meeting-details-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await pointAndClick(window, toggle);
  const details = sheet.getByTestId("meeting-sheet-details");
  await expect(details).toBeVisible();
  return details;
}

/** Waits until a recording meeting's Transcript has its first finished line. */
export async function firstTranscriptLine(window: Page, timeout = 20_000): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(async () =>
          (
            await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings()
          ).some((each) => each.status !== "stopped" && (each.transcript?.lines ?? 0) > 0),
        ),
      { timeout },
    )
    .toBe(true);
}

/** Waits until a stopped meeting's Transcript is saved: its page says nothing of it (#2527). */
export async function transcriptSaved(window: Page, timeout = 30_000): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(async () =>
          (
            await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings()
          ).some((each) => each.status === "stopped" && each.transcript?.state === "saved"),
        ),
      { timeout },
    )
    .toBe(true);
}

/**
 * The Transcript sheet, then its "Open beside" once the Transcript has a line: the live Transcript
 * in a tab of the next group, and the sheet folded back to the notes (#138, #3762).
 */
export async function openTranscriptBeside(window: Page, timeout = 20_000): Promise<void> {
  await firstTranscriptLine(window, timeout);
  const sheet = await openMeetingSheet(window);
  const beside = sheet.getByTestId("meeting-sheet-beside");
  await expect(beside).toBeEnabled();
  await pointAndClick(window, beside);
  await expect(sheet).toBeHidden();
  await expect(window.getByTestId("viewer-transcript")).toBeVisible();
}

/** The turn of a Transcript a line is in: its Speaker, its time and its Add to note. */
export const turnOf = (line: Locator): Locator => line.locator("xpath=ancestor::*[@data-turn][1]");

/**
 * Starts recording from a Meeting's start block, where a Note shows one (a calendar event's, or
 * one whose start failed): the meeting's control at the Note's foot, recording.
 */
export async function startRecording(window: Page, start: Locator): Promise<Locator> {
  const record = start.getByTestId("meeting-start-record");
  await record.hover();
  await record.click();
  const control = window.getByTestId("meeting-foot");
  await expect(control).toHaveAttribute("data-status", "recording");
  return control;
}

/** Opens Settings from the sidebar, on its Privacy page. */
export async function openPrivacySettings(window: Page): Promise<Locator> {
  await openSettings(window, "privacy");
  const privacy = window.getByTestId("privacy-settings");
  await privacy.waitFor();
  return privacy;
}

/** Opens a Document's ⋯ menu from its item in All, for rename, its original file, and delete. */
export async function openDocumentMenu(item: Locator): Promise<void> {
  await item.hover();
  await item.getByTestId("document-file-menu").click();
}

/**
 * Opens a sentence's check card's one ⋯, which holds every action that isn't one of its buttons,
 * then About this check (#2869), and gives back the menu. Esc closes it again.
 */
export async function openCardMenu(window: Page, card: Locator): Promise<Locator> {
  await pointAndClick(window, card.getByTestId("check-menu"));
  const menu = card.getByTestId("check-actions");
  await expect(menu).toBeVisible();
  return menu;
}

/** Opens a check card's folded rows, the parts that are fine and those left out, with Show (#2869). */
export async function showFoldedParts(window: Page, card: Locator): Promise<void> {
  const show = card.getByTestId("claim-parts-show");
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await pointAndClick(window, show);
  await expect(show).toHaveAttribute("aria-expanded", "true");
}

/**
 * Opens a Document's Tags menu in the sidebar and returns the Tags it has
 * (each a checked item, with `data-source`).
 * Esc closes the menu again.
 */
export async function openDocumentTags(item: Locator): Promise<Locator> {
  await item.hover();
  await item.getByTestId("document-tags-menu").click();
  const menu = item.getByTestId("document-tags-popover");
  await expect(menu).toBeVisible();
  // The Tags it has, in the picker's field.
  return menu.getByTestId("tag-token");
}

export async function openViewerVersions(window: Page, viewer: Locator): Promise<void> {
  await pointAndClick(window, viewer.getByTestId("document-file-menu"));
  await pointAndClick(window, window.getByTestId("document-versions"));
}

/**
 * Sets where new files go (the Output location) through the core's bridge, as
 * Settings › General would, so the next save goes there without asking.
 */
export async function useOutputLocation(window: Page, folder: string): Promise<void> {
  await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setOutputLocation(path);
  }, folder);
}

/** What the result line says of a file saved in a folder, which it names as well as the file. */
export function savedLine(name: string, folder: string, language: "en" | "zh-CN" = "en"): string {
  return language === "zh-CN"
    ? `已保存“${name}”到“${basename(folder)}”`
    : `Saved “${name}” in ${basename(folder)}`;
}

/** Opens the assistant's ⋯ and its Move assistant row, whose submenu has the places it docks. */
export async function openMoveAssistant(window: Page): Promise<void> {
  await window.getByTestId("assistant-more").click();
  await window.getByTestId("assistant-menu-move").click();
  await expect(window.getByTestId("assistant-menu-docks")).toBeVisible();
}

/** Docks or floats the assistant from its ⋯ › Move assistant. */
export async function moveAssistant(
  window: Page,
  place: "right" | "left" | "bottom" | "float",
): Promise<void> {
  await openMoveAssistant(window);
  await pointAndClick(window, window.getByTestId(`assistant-menu-${place}`));
}

/** The result line's saved file, once it says it saved one. */
export async function savedPath(window: Page, name: string): Promise<string> {
  const done = window.getByTestId("export-result").getByTestId("export-done");
  await expect(done).toContainText(`Saved “${name}” in `, { timeout: 30_000 });
  return (await done.getAttribute("title")) ?? "";
}

/** The example Note's own ⋯, which holds the other examples and Remove examples. */
export async function examplesMenu(window: Page): Promise<Locator> {
  await openExample(window);
  return openPageMenu(window);
}

/**
 * Opens a saved page in a window of its own, in a session with the network off that records
 * every request it is asked for (`requestsMade`), as a reader opening the file in a browser would.
 */
export async function openSavedPage(app: ElectronApplication, path: string): Promise<Page> {
  const opened = app.waitForEvent("window");
  await app.evaluate(async ({ BrowserWindow, session }, file) => {
    const offline = session.fromPartition("saved-page", { cache: false });
    offline.enableNetworkEmulation({ offline: true });
    const requested: string[] = [];
    (globalThis as { savedPageRequests?: string[] }).savedPageRequests = requested;
    offline.webRequest.onBeforeRequest((details, callback) => {
      requested.push(details.url);
      callback({ cancel: !details.url.startsWith("file:") });
    });
    const window = new BrowserWindow({
      width: 1100,
      height: 760,
      useContentSize: true,
      // macOS keeps a window no taller than the screen otherwise, and CI's Mac has a small one.
      enableLargerThanScreen: true,
      webPreferences: {
        session: offline,
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });
    await window.loadFile(file);
  }, path);
  const page = await opened;
  await page.waitForLoadState("load");
  return page;
}

/** Every address the page `openSavedPage` opened has asked for, the ones it was refused included. */
export const requestsMade = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as { savedPageRequests?: string[] }).savedPageRequests ?? []);

/** The menu of the Mind's tab, opened by a right-click on the tab, as a person opens it. */
export async function tabMenu(window: Page): Promise<Locator> {
  const tab = window.getByRole("tab", { selected: true }).first();
  await pointAndClick(window, tab, { button: "right" });
  const menu = tab.locator("..").getByTestId("tab-actions");
  await expect(menu).toBeVisible();
  return menu;
}

/** Splits the shown tab to the right from its menu, as a person does: a copy of it in a new group. */
export async function splitFromTabMenu(window: Page): Promise<void> {
  const menu = await tabMenu(window);
  await pointAndClick(window, menu.getByTestId("tab.split"));
}

/** "Import a Word file…" from the "+" menu; the test answers the system's open dialog first. */
export async function importWordFromMenu(window: Page): Promise<Locator> {
  const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
  if ((await hidden.count()) > 0) {
    await window.getByTestId("sidebar-toggle").click();
    await expect(hidden).toHaveCount(0);
  }
  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-more").click();
  await window.getByTestId("plus-import-word").click();
  const dialog = window.getByTestId("word-import-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Writes a Word file named `name` into `folder` and imports it from the + menu, as the User picks one. */
export async function importWordFile(
  app: ElectronApplication,
  window: Page,
  folder: string,
  name: string,
  bytes: Buffer,
): Promise<void> {
  const path = join(folder, name);
  await writeFile(path, bytes);
  await interceptOpenDialog(app, path);
  const dialog = await importWordFromMenu(window);
  await dialog.getByTestId("word-import-confirm").click();
  await expect(dialog).toBeHidden();
}

/** The Export button's menu, then Export options…, which opens the sheet. */
export async function openExportOptions(window: Page): Promise<void> {
  await pointAndClick(window, window.getByTestId("export-mind"));
  await pointAndClick(window, window.getByTestId("export-options"));
}

/** Export options…, from the Export button's menu; resolves once the sheet shows `title`. */
export async function openOptions(window: Page, title: string): Promise<void> {
  await openExportOptions(window);
  await expect(window.getByTestId("export-dialog").getByRole("heading")).toHaveText(title);
}

/** Share as a web page…, from Export › More formats; resolves once its sheet shows. */
export async function openShareSheet(window: Page): Promise<void> {
  await pointAndClick(window, window.getByTestId("export-mind"));
  await pointAndClick(window, window.getByTestId("export-more"));
  await pointAndClick(window, window.getByTestId("export-share-web-page"));
  await expect(window.getByTestId("share-dialog")).toBeVisible();
}

/**
 * Test hook for opening a folder in the system's file manager: from now on
 * the main process records the path instead (see `pathsOpened`).
 */
export async function interceptOpenPath(app: ElectronApplication) {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { pathsOpened?: unknown }).pathsOpened = opened;
    shell.openPath = async (path: string) => {
      opened.push(path);
      return "";
    };
  });
}

/** The paths the intercepted file manager was asked to open. */
export function pathsOpened(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as { pathsOpened?: string[] }).pathsOpened ?? []);
}

/**
 * Test hook for showing a file in the system's file manager: from now on the
 * main process records the path instead (see `pathsShown`).
 */
export async function interceptShowItemInFolder(app: ElectronApplication) {
  await app.evaluate(({ shell }) => {
    const shown: string[] = [];
    (globalThis as { pathsShown?: unknown }).pathsShown = shown;
    shell.showItemInFolder = (path: string) => {
      shown.push(path);
    };
  });
}

/** The paths the intercepted file manager was asked to show. */
export function pathsShown(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as { pathsShown?: string[] }).pathsShown ?? []);
}

/** Every request the scripted chat model was sent: where it would have gone, and with which key. */
export const fakeChatRequests = (app: ElectronApplication) =>
  app.evaluate(
    () =>
      (
        globalThis as {
          incarnamindFakeChatRequests?: {
            service: string;
            endpoint: string | null;
            apiKey: string | null;
          }[];
        }
      ).incarnamindFakeChatRequests ?? [],
  );

/** Puts text on the clipboard and pastes it with the keyboard, as a person would. */
export async function pasteText(app: ElectronApplication, window: Page, text: string) {
  await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);
  await window.keyboard.press("ControlOrMeta+v");
}

/**
 * Test hook for the system's open dialog: from now on the main process
 * answers it with `path` instead of showing it, e.g. the folder to link; with several paths, as
 * if all were chosen.
 */
export async function interceptOpenDialog(app: ElectronApplication, path: string | string[]) {
  await app.evaluate(
    ({ dialog }, picked) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: picked,
      })) as unknown as typeof dialog.showOpenDialog;
    },
    Array.isArray(path) ? path : [path],
  );
}

/** Test hook for the system's save dialog: from now on it answers `path` at once, as if chosen. */
export async function interceptSaveDialog(app: ElectronApplication, path: string) {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath: picked,
    })) as unknown as typeof dialog.showSaveDialog;
  }, path);
}

/**
 * Test hook for the system browser: from now on the main process records the
 * URLs it would open (see `urlsOpened`), and opens nothing.
 */
export async function interceptOpenExternal(app: ElectronApplication) {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { urlsOpened?: unknown }).urlsOpened = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
}

/** The URLs the intercepted system browser was asked to open. */
export function urlsOpened(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as { urlsOpened?: string[] }).urlsOpened ?? []);
}

export function ollamaAppOpened(app: ElectronApplication) {
  return app.evaluate(
    () =>
      (globalThis as { incarnamindOllamaApp?: { opened: number } }).incarnamindOllamaApp?.opened ??
      0,
  );
}

/**
 * Signs in with ChatGPT through the core's bridge, against the local stand-in for OpenAI the app
 * was launched with (`chatGpt`), and saves the plan with its first model: the interface adds no
 * plan (#3767).
 */
export async function signInWithChatGpt(
  app: ElectronApplication,
  window: Page,
  openai: FakeOpenAIServer,
): Promise<void> {
  await interceptOpenExternal(app);
  await acceptPlainTextKeys(window);
  const signedIn = window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const result = await core.signInToChatGpt();
    if (!result.ok) throw new Error(result.error.message);
    const modelId = result.status.models[0]?.id;
    if (!modelId) throw new Error("The stand-in offered no models.");
    await core.saveChatProvider({ kind: "chatgpt", modelId });
  });
  await expect.poll(() => urlsOpened(app)).toHaveLength(1);
  const [authorize] = await urlsOpened(app);
  expect((await signInAt(openai, authorize ?? "")).status).toBe(200);
  await signedIn;
}

/**
 * "Link a folder…" from the sidebar's "+" menu (or `button`): the system's
 * folder picker (answered by the test with `path`), then the link dialog's
 * preview. Returns the dialog, with the preview counted. Choose a layout in
 * it, then `confirmLink`.
 */
export async function previewLink(
  app: ElectronApplication,
  window: Page,
  path: string,
  button?: Locator,
): Promise<Locator> {
  await interceptOpenDialog(app, path);
  if (button) await button.click();
  else {
    const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
    if ((await hidden.count()) > 0) {
      await window.getByTestId("sidebar-toggle").click();
      await expect(hidden).toHaveCount(0);
    }
    await window.getByTestId("plus-menu").click();
    await window.getByTestId("plus-add-documents").click();
  }
  const dialog = window.getByTestId("link-folder-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("link-folder-files")).toBeVisible();
  return dialog;
}

/** "Link folder" in the link dialog; it closes. */
export async function confirmLink(dialog: Locator): Promise<void> {
  await dialog.getByTestId("link-folder-confirm").click();
  await expect(dialog).toBeHidden();
}

/** Links a folder as the User does: "Link a folder…", the picker, then "Link folder" in the dialog. */
export async function linkFolderFromSidebar(
  app: ElectronApplication,
  window: Page,
  path: string,
): Promise<void> {
  await confirmLink(await previewLink(app, window, path));
}

/** A Linked folder's line in All, once All is filtered to it, by its folder's name on disk. */
export const linkedFolderRow = (window: Page, name: string) =>
  window.getByTestId("all-folder-line").filter({ hasText: name });

/** Shows a linked folder's Folder in All from its row in the sidebar's Folders, by its folder's name on disk (#4169). */
export async function openLinkedFolder(window: Page, name: string): Promise<void> {
  await openAll(window);
  await expect(sidebarFolder(window, name)).toBeVisible({ timeout: 15_000 });
  await openFolderInAll(window, name);
}

/** Opens the ⋯ menu of the Folder All is filtered to, a Linked folder's included. Returns the menu. */
export async function openLinkedFolderMenu(line: Locator): Promise<Locator> {
  await line.getByTestId("folder-menu").click();
  const menu = line
    .page()
    .locator('[data-testid="folder-actions"], [data-testid="linked-folder-actions"]')
    .filter({ visible: true });
  await expect(menu).toBeVisible();
  return menu;
}

/**
 * Opens the Library in a group beside the Mind, the focus staying in the
 * Mind, or closes every group but the Mind's, through the core's bridge: the
 * Mind then has half the card, as beside a Document, or all of it.
 */
export async function setGroupBeside(window: Page, open: boolean): Promise<void> {
  await window.evaluate(async (show) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const layout = await bridge.getLayout("main");
    if (show && layout.groups.length === 1) {
      const [only] = layout.groups;
      const hasLibrary = only?.tabs.some((tab) => tab.item.kind === "library") ?? false;
      const hasHome = only?.tabs.some((tab) => tab.item.kind === "home") ?? false;
      const item = !hasLibrary
        ? ({ kind: "library" } as const)
        : !hasHome
          ? ({ kind: "home" } as const)
          : ({ kind: "library" } as const);
      if (hasLibrary && hasHome && only) {
        const existing = only.tabs.find((tab) => tab.item.kind === "library");
        if (existing) await bridge.changeLayout("main", { type: "close", tabId: existing.id });
      }
      await bridge.changeLayout("main", {
        type: "open",
        item,
        where: { in: "side" },
        focus: false,
      });
    } else if (!show) {
      const keep =
        layout.groups.find((group) => group.tabs.some((tab) => tab.item.kind === "mind")) ??
        layout.groups[0];
      for (const group of layout.groups) {
        if (group.id !== keep?.id) {
          await bridge.changeLayout("main", { type: "closeGroup", groupId: group.id });
        }
      }
    }
  }, open);
  await expect(window.getByTestId("tab-group")).toHaveCount(open ? 2 : 1);
}

/**
 * Places the window's assistant (#253) through the core's bridge, as its ⋯
 * menu does: for a spec about something else that needs the card's room, such
 * as two groups side by side in a narrow window (docked at the bottom).
 */
export async function placeAssistant(window: Page, place: Partial<AssistantPlace>): Promise<void> {
  await window.evaluate(async (given) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.changeLayout("main", { type: "assistant", place: given });
  }, place);
  const assistant = window.getByTestId("assistant");
  if (place.dock) await expect(assistant).toHaveAttribute("data-chosen-dock", place.dock);
  if (place.folded !== undefined) {
    if (place.folded) await expect(assistant).toHaveAttribute("data-folded", "true");
    else await expect(assistant).not.toHaveAttribute("data-folded");
  }
}

/**
 * Opens a Document at a location as a Citation does, through the test hook: as a
 * preview in the group right of the Mind the User is in (made if needed); with
 * no Mind in front, as from the sidebar.
 */
export async function openDocumentAt(window: Page, location: DocumentLocation): Promise<void> {
  await window.evaluate((at) => {
    const hooks = (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks;
    if (!hooks) throw new Error("Test hooks are off: launch with INCARNAMIND_TEST_HOOKS=1.");
    hooks.openDocument(at);
  }, location);
}

/**
 * The next Skill import in Settings gets this path instead of the system's
 * open dialog, which a test can't drive, through the test hook.
 */
export async function interceptSkillPicker(window: Page, path: string): Promise<void> {
  await window.evaluate((picked) => {
    const hooks = (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks;
    if (!hooks) throw new Error("Test hooks are off: launch with INCARNAMIND_TEST_HOOKS=1.");
    hooks.interceptSkillPicker(picked);
  }, path);
}

/** Not in a Folder lists its first five Documents, then "Show N more Documents". */
const FIRST_LISTED = 5;

/** How long the core may take to read a Document: expect's 5 s runs out on a loaded runner (#1741). */
const DOCUMENT_READY_WAIT_MS = 30_000;

/**
 * Adds files through the sidebar's file picker and waits until each is
 * processed and ready. Each shows Not in a Folder (its first five, if more).
 */
export async function addDocuments(window: Page, paths: string[]): Promise<void> {
  await window.getByTestId("add-documents-input").setInputFiles(paths);
  const names = paths.map((path) => basename(path));
  await expect
    .poll(
      () =>
        window.evaluate(async (wanted) => {
          const documents = await (
            globalThis as unknown as { incarnamind: CoreBridge }
          ).incarnamind.listDocuments();
          return wanted.filter((name) =>
            documents.some(
              (each) =>
                each.status === "ready" &&
                (each.path.endsWith(`/${name}`) || each.path.endsWith(`\\${name}`)),
            ),
          ).length;
        }, names),
      { timeout: DOCUMENT_READY_WAIT_MS * Math.max(1, Math.ceil(paths.length / FIRST_LISTED)) },
    )
    .toBe(names.length);
}

/**
 * Sizes the app's page, e.g. to its narrowest (900px wide, the minimum) or a
 * wide one, as `WINDOW_SIZE` is: its content, without Linux's menu bar. The
 * screen may not have room for the height (see `WINDOW_SIZE`), so only the
 * width is waited for.
 */
export async function setWindowSize(
  app: ElectronApplication,
  window: Page,
  width: number,
  height: number,
): Promise<void> {
  await resizeContent(app, window, width, height);
}

/** Sizes the window until the Note's own pane — its page, beside a viewer in a split — is `width` wide. */
export async function sizeNote(
  app: ElectronApplication,
  window: Page,
  width: number,
): Promise<void> {
  const page = window.locator(".mind-tab-page");
  // A split needs the window's two groups apart, which ends under 1,000px.
  let windowWidth = Math.max(width + 700, 1100);
  for (let tries = 0; tries < 8; tries++) {
    await setWindowSize(app, window, windowWidth, 900);
    const have = (await page.boundingBox())?.width ?? 0;
    if (Math.abs(have - width) <= 3) return;
    windowWidth = Math.max(1000, windowWidth + Math.round(width - have));
  }
}

/** Sizes the window until the Mind's column is `width` wide: the sidebar and the assistant take the rest. */
export async function sizeMind(
  app: ElectronApplication,
  window: Page,
  width: number,
): Promise<void> {
  const column = window.locator(".mind-column");
  // Past 1,000px the sidebar stops taking room, so a window under it can't make a column this narrow.
  let windowWidth = Math.max(width + 600, 1000);
  for (let tries = 0; tries < 4; tries++) {
    await setWindowSize(app, window, windowWidth, 900);
    const have = (await column.boundingBox())?.width ?? 0;
    if (Math.abs(have - width) <= 1) return;
    windowWidth += Math.round(width - have);
  }
  await expect
    .poll(async () => Math.abs(((await column.boundingBox())?.width ?? 0) - width))
    .toBeLessThanOrEqual(1);
}

const SIZE_WAIT_MS = 30_000;
const REPORT_WAIT_MS = 2_000;
/** How long the core may take to answer the page at a launch, on a loaded runner (#1741). */
const LIVE_WAIT_MS = 30_000;

async function within<T>(answer: Promise<T>, otherwise: T, ms = REPORT_WAIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((settle) => {
    timer = setTimeout(() => settle(otherwise), ms);
  });
  try {
    return await Promise.race([answer, late]);
  } catch {
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks for the content size once, waits until the page has it, then until the
 * page has drawn a frame at it. Chromium sends a page its next size only after
 * the page has drawn at the one before. On a runner's first launch the first
 * frames can take seconds, so a size asked right after the launch's waited
 * that long, while the page still reported the old one (#432). The launch also
 * waits for the height; `setWindowSize` only the width.
 */
async function resizeContent(
  app: ElectronApplication,
  window: Page,
  width: number,
  height: number,
  { message, waitForHeight = false }: { message?: string; waitForHeight?: boolean } = {},
): Promise<void> {
  let browserWindow: Awaited<ReturnType<ElectronApplication["browserWindow"]>> | null = null;
  const look = () =>
    window.evaluate(() => ({ width: globalThis.innerWidth, height: globalThis.innerHeight }));
  // One budget for the whole size, so a step that stops answering can't hold the test past it
  // and the report below still says what happened (#1741).
  const deadline = Date.now() + SIZE_WAIT_MS;
  const left = () => Math.max(1, deadline - Date.now());
  try {
    browserWindow = await within(app.browserWindow(window), null, left());
    if (browserWindow === null) throw new Error("the main process did not answer for its window");
    const sized = browserWindow;
    await within(
      sized.evaluate((win, asked) => win.setContentSize(asked.width, asked.height), {
        width,
        height,
      }),
      undefined,
      left(),
    );
    await expect
      .poll(
        async () => {
          const page = await look();
          return [page.width, waitForHeight ? page.height : height];
        },
        // A loaded runner can take far longer than expect's 5 s to draw the frame the size waits
        // for (#432); this still ends early enough in the test's 60 s to report what it saw.
        { message, timeout: left() },
      )
      .toEqual([width, height]);
  } catch (error) {
    // A window that has stopped answering must not take the report down with it.
    const evidence = await keepWhatTheAppWasDoing(app);
    const [content, page, drawing] = await Promise.all([
      browserWindow === null
        ? "unknown (the app's main process didn't answer for its window)"
        : within(
            browserWindow.evaluate((win) => win.getContentSize().join(" × ")),
            "unknown (the app's main process isn't answering)",
          ),
      within(
        look().then((size) => `${size.width} × ${size.height}`),
        "unknown (the page isn't answering)",
      ),
      within(
        window.evaluate(
          () => new Promise<string>((drawn) => requestAnimationFrame(() => drawn("drawing"))),
        ),
        "not drawing frames",
      ),
    ]);
    throw new Error(
      `${message ?? "The window did not reach its size"}: asked ${width} × ${height}; the window's content is ${content}; the page is ${page}, ${drawing}.${evidence}`,
      { cause: error },
    );
  }
  await window.evaluate(
    () =>
      new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => drawn(null)))),
  );
}

/**
 * Keeps what the main process was doing when it stopped answering: a native stack sample, since
 * a main thread blocked in a dialog can't answer for itself, and the end of its log. Both are
 * kept with the failed test's attachments, and the log's last lines also go into the error, which
 * CI shows without opening a file. A launch that passes pays none of it (#1741).
 */
async function keepWhatTheAppWasDoing(app: ElectronApplication): Promise<string> {
  const info = test.info();
  const pid = mainProcessIds.get(app);
  let sampled = false;
  // The failure being reported can already have used most of the test's time: the sample may
  // take no more than what is left, or the report itself would never be made.
  const budget = info.timeout - info.duration - 1_000;
  if (pid !== undefined && budget > 0) {
    const path = info.outputPath("main-process-sample.txt");
    sampled = sampleMainProcess(pid, path, budget);
    if (sampled) {
      await info
        .attach("main-process-sample", { path, contentType: "text/plain" })
        .catch(() => undefined);
    }
  }
  const log = lastLogLines(openApps.get(app));
  return [
    log === "" ? "" : `\nThe app's log ends with:\n${log}`,
    sampled ? "\nThe main process's stack sample is attached as main-process-sample." : "",
  ].join("");
}

function sampleMainProcess(pid: number, path: string, budgetMs: number): boolean {
  const deadline = Date.now() + budgetMs;
  const left = (cap: number) => Math.min(cap, deadline - Date.now());
  if (process.platform === "darwin") {
    const timeout = left(10_000);
    if (timeout <= 0) return false;
    const sampled = spawnSync("sample", [`${pid}`, "1", "-file", path], { timeout });
    return sampled.status === 0 && existsSync(path);
  }
  if (process.platform !== "linux") return false;
  for (const [command, args] of [
    ["eu-stack", ["-p", `${pid}`]],
    ["gdb", ["-batch", "-ex", "thread apply all bt", "-p", `${pid}`]],
  ] as const) {
    const timeout = left(12_000);
    if (timeout <= 0) break;
    const stack = spawnSync(command, args, { encoding: "utf8", timeout });
    if (stack.status !== 0 || stack.stdout === "") continue;
    try {
      writeFileSync(path, stack.stdout);
      return true;
    } catch {
      // The stack couldn't be kept: the log tail still reports the failure.
    }
  }
  return false;
}

function lastLogLines(dataDir: string | undefined, lines = 12): string {
  if (dataDir === undefined) return "";
  try {
    return readFileSync(join(dataDir, "logs", LOG_FILE), "utf8")
      .trimEnd()
      .split("\n")
      .slice(-lines)
      .join("\n");
  } catch {
    return "";
  }
}

function uncaughtLogLines(dataDir: string): string[] {
  try {
    return readFileSync(join(dataDir, "logs", LOG_FILE), "utf8")
      .split("\n")
      .filter((line) => line.includes("main.uncaught"));
  } catch {
    return [];
  }
}

/** What the page copies goes to `copied` instead of the machine's clipboard. */
export async function catchCopies(window: Page): Promise<void> {
  await window.evaluate(() => {
    const caught = globalThis as unknown as { copied?: string };
    navigator.clipboard.writeText = async (text: string) => {
      caught.copied = text;
    };
  });
}

/** What the page last copied since `catchCopies`. */
export const copied = (window: Page) =>
  window.evaluate(() => (globalThis as unknown as { copied?: string }).copied ?? "");

/** What the Edit menu's Undo would take back now, by its label. */
export const undoMenuItem = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("edit.undo");
    return { label: item?.label ?? "", enabled: item?.enabled ?? false };
  });

/** Pushes a core event to the window, as the core does when something happens. */
export const emit = (app: ElectronApplication, name: string, payload: unknown) =>
  app.evaluate(
    ({ BrowserWindow }, sent) => {
      for (const each of BrowserWindow.getAllWindows()) {
        each.webContents.send(sent.channel, sent.name, sent.payload);
      }
    },
    { channel: EVENT_CHANNEL, name, payload },
  );

/** Switches the interface's language, as Settings does. */
export function setLanguage(window: Page, language: "en" | "zh-CN"): Promise<unknown> {
  return window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: value },
      }),
    language,
  );
}

/** Has what the assistant writes checked as it lands, as its switch in Settings does: off on a fresh profile (#3154). */
export function checkAssistantWrites(window: Page): Promise<unknown> {
  return window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
      user: { checkAssistantWrites: true },
    }),
  );
}

/** The scale a copy's transform says, 1 with none. */
export const scaleOf = (transform: string) => Number(/^matrix\(([^,]+),/.exec(transform)?.[1] ?? 1);

/** How many animations are running (src/renderer/src/motion.ts), leaving copies included. */
export function motionRunning(window: Page): Promise<number> {
  return window.evaluate(
    () =>
      (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks?.motionRunning() ??
      0,
  );
}

/** The copies of closed menus and popovers still fading where they were, which nothing else can see. */
export function leavingCopies(window: Page) {
  return window.evaluate(
    () =>
      (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks?.leavingCopies() ??
      [],
  );
}

/**
 * How an element shows now: its opacity, its transform's scale and vertical
 * shift, its transform origin, and where it is laid out without the transform.
 */
export function motionLook(target: Locator) {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
    const [originX = "0", originY = "0"] = style.transformOrigin.split(" ");
    const box = element.getBoundingClientRect();
    return {
      opacity: Number(style.opacity),
      scale: matrix.a,
      y: matrix.f,
      originX: Number.parseFloat(originX),
      originY: Number.parseFloat(originY),
      left: box.left - matrix.e - (1 - matrix.a) * Number.parseFloat(originX),
      top: box.top - matrix.f - (1 - matrix.d) * Number.parseFloat(originY),
    };
  });
}

/**
 * Waits until nothing moves (src/renderer/src/motion.ts): no animation
 * running, and no closed menu still fading where it was. For a test that
 * measures or pictures what just opened, closed or moved.
 */
export async function motionSettled(window: Page): Promise<void> {
  await expect
    .poll(() =>
      window.evaluate(
        () =>
          (
            globalThis as { incarnamindTestHooks?: TestHooks }
          ).incarnamindTestHooks?.motionRunning() ?? 0,
      ),
    )
    .toBe(0);
}

/** A design token (`--color-warning-wash`) as the colour the browser draws it in. */
export function tokenColor(window: Page, token: string): Promise<string> {
  return window.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, token);
}

/** The colours an element is drawn in: its text and its background. */
export function paintOf(target: Locator): Promise<{ color: string; background: string }> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, background: style.backgroundColor };
  });
}

/**
 * Clicks `target` where it is now, as a person does, without waiting for it to
 * stop moving (a menu still growing from its button): the app takes a click
 * during an animation. For a test that races work in the background, which
 * waiting would let finish first.
 */
export async function clickNow(window: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't on screen.");
  await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await window.mouse.down();
  await window.mouse.up();
}

/** How long an Answer may have no words before its line says how long it takes (15 seconds), so a test needn't wait that long. */
export async function setSilentWaitMs(window: Page, ms: number): Promise<void> {
  await window.evaluate(
    (value) =>
      (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks?.setSilentWaitMs(
        value,
      ),
    ms,
  );
}

/** How long a Document may take to open before the viewer says it couldn't (15 seconds), so a test needn't wait that long. */
export async function setViewerOpenLimitMs(window: Page, ms: number): Promise<void> {
  await window.evaluate((value) => {
    const hooks = (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks;
    if (!hooks) throw new Error("The app has no test hooks.");
    hooks.setViewerOpenLimitMs(value);
  }, ms);
}

/** How the latest Answer's wait showed as it ran: joined on its step's row, or alone on the second. */
export type AnswerWaitForm = {
  at: number;
  form: "joined" | "row";
  text: string;
  step: string;
};

/** Watches the wait of the latest Answer as it runs, with when each form first showed, for a test that must not miss a brief one. */
export async function watchAnswerWaits(window: Page): Promise<() => Promise<AnswerWaitForm[]>> {
  await window.evaluate(() => {
    const seen: AnswerWaitForm[] = [];
    (globalThis as unknown as { seenAnswerWaits: AnswerWaitForm[] }).seenAnswerWaits = seen;
    let last: string | null = null;
    const record = () => {
      const assistant = document.querySelector('[data-testid="assistant"]');
      const answer = [
        ...(assistant?.querySelectorAll('[data-testid="assistant-answer"]') ?? []),
      ].at(-1);
      const row = answer?.querySelector('[data-testid="answer-steps-wait-row"]');
      const joined = answer?.querySelector(
        '.answer-steps-live-row:not(.answer-steps-live-row--second) [data-testid="answer-steps-wait"]',
      );
      const form: AnswerWaitForm["form"] | null = row ? "row" : joined ? "joined" : null;
      const text = (row ?? joined)?.textContent ?? "";
      const step =
        answer?.querySelector('[data-testid="answer-steps-live"]')?.getAttribute("data-step") ?? "";
      const key = form === null ? null : `${form}\u0000${text}\u0000${step}`;
      if (key === last) return;
      last = key;
      if (form !== null) seen.push({ at: Date.now(), form, text, step });
    };
    new MutationObserver(record).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  return () =>
    window.evaluate(
      () => (globalThis as unknown as { seenAnswerWaits: AnswerWaitForm[] }).seenAnswerWaits,
    );
}

/** Records the Answers already in `dataDir` as taking `ms` to their first word, so the line knows a usual wait. */
export async function answersTookAboutAMinute(dataDir: string, ms = 62_000): Promise<void> {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    db.run(
      "UPDATE conversation_messages SET steps = json_set(steps, '$.firstWordMs', ?) WHERE kind = 'answer'",
      [ms],
    );
  } finally {
    db.close();
  }
}

/** Plays every animation at `speed` (0.2: five times slower), so a test can look, or act, during one. */
export async function setMotionSpeed(window: Page, speed: number): Promise<void> {
  await window.evaluate(
    (value) =>
      (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks?.setMotionSpeed(
        value,
      ),
    speed,
  );
}

/**
 * Waits until the core has this many Documents ready, wherever the sidebar
 * lists them (a Folder starts closed, and lists its first few).
 */
export async function expectReadyDocuments(window: Page, count: number): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(
          async () =>
            (
              await (
                globalThis as unknown as { incarnamind: CoreBridge }
              ).incarnamind.listDocuments()
            ).filter((each) => each.status === "ready").length,
        ),
      { timeout: 30_000 },
    )
    .toBe(count);
}

/**
 * Ends the first open as a User does, so the shell shows everything, as it does for a returning
 * User: their first ask of an AI, a file of their own read, a Citation checked.
 */
export async function leaveFirstOpen(window: Page): Promise<void> {
  await markSteps(window, { askedOwn: true, indexed: true, citationChecked: true });
}

/** Marks steps of the first open done (or hides it), as the User doing them would. */
export async function markSteps(window: Page, done: object): Promise<void> {
  await window.evaluate(async (patch) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const { device } = await bridge.getSettings();
    await bridge.updateSettings({
      device: { gettingStarted: { ...device.gettingStarted, ...patch } },
    });
  }, done);
}

/** Which steps of the first open the core holds as done. */
export const gettingStarted = (window: Page) =>
  window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.getSettings()).device.gettingStarted;
  });

/** The id of the Document named `name`, or else of the first whose name holds it. */
export async function documentIdOf(window: Page, name: string): Promise<string> {
  const id = await window.evaluate(async (wanted) => {
    const documents = await (
      globalThis as unknown as { incarnamind: CoreBridge }
    ).incarnamind.listDocuments();
    return (
      documents.find((each) => each.name === wanted) ??
      documents.find((each) => each.name.includes(wanted))
    )?.id;
  }, name);
  if (!id) throw new Error(`No Document named ${name}.`);
  return id;
}

/** How many of a canvas's pixels are dark: more than zero once something is drawn on it. */
export function darkPixels(canvas: Locator): Promise<number> {
  return canvas.evaluate((element) => {
    const drawing = element as unknown as {
      width: number;
      height: number;
      getContext(kind: "2d"): {
        getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
      };
    };
    const { data } = drawing.getContext("2d").getImageData(0, 0, drawing.width, drawing.height);
    let dark = 0;
    for (let index = 0; index < data.length; index += 4) {
      if ((data[index] as number) < 128 && (data[index + 3] as number) > 0) dark++;
    }
    return dark;
  });
}

/** The box of the words in an element, in CSS pixels: not of the element, which may be padded or overlap its neighbour. */
export function textBoxOf(target: Locator) {
  return target.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  });
}

/** ⌘K's rows for what it found, not its last row, which asks about the words typed. */
export const paletteFound = (window: Page): Locator =>
  window.locator('[data-testid="palette-item"]:not([data-kind="ask"])');

export function lastLineBoxOf(target: Locator) {
  return target.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = [...range.getClientRects()].at(-1);
    if (!rect) throw new Error("The element has no text.");
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
}

/** A rectangle in the window, as a change or a page view measures one. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const boxRight = (box: Box) => box.x + box.width;
export const boxBottom = (box: Box) => box.y + box.height;
export const boxesOverlap = (a: Box, b: Box) =>
  a.x < boxRight(b) && b.x < boxRight(a) && a.y < boxBottom(b) && b.y < boxBottom(a);

export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element isn't on screen.");
  return box;
}

/** What a change shows, as one box over all of its lines, and the line after it when it has one. */
export async function changeOnScreen(
  editor: Locator,
  insert: Locator,
): Promise<{ change: Box; next: Box | null }> {
  const id = await insert.getAttribute("data-proposal-id");
  if (!id) throw new Error("The change has no id.");
  return editor.evaluate((board, proposalId) => {
    const parts = [...board.querySelectorAll(`[data-proposal-id="${proposalId}"]`)];
    let change: { x: number; y: number; width: number; height: number } | null = null;
    for (const part of parts) {
      const rect = part.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const left: number = change ? Math.min(change.x, rect.x) : rect.x;
      const top: number = change ? Math.min(change.y, rect.y) : rect.y;
      const right: number = change ? Math.max(change.x + change.width, rect.right) : rect.right;
      const bottom: number = change ? Math.max(change.y + change.height, rect.bottom) : rect.bottom;
      change = { x: left, y: top, width: right - left, height: bottom - top };
    }
    if (!change) throw new Error("The change doesn't show.");
    const last = parts.at(-1);
    const block = last?.closest("p, h1, h2, h3, li, blockquote, pre");
    const next = block?.nextElementSibling?.getBoundingClientRect();
    return {
      change,
      next:
        next && next.width > 0 && next.height > 0
          ? { x: next.x, y: next.y, width: next.width, height: next.height }
          : null,
    };
  }, id);
}

/**
 * What of `scope`, itself included, is cut by a box that hides what overflows it, sideways or
 * below, with the words cut: empty when every word in it shows whole.
 */
export const cutIn = (scope: Locator): Promise<string[]> =>
  scope.evaluate((root) =>
    [root, ...root.querySelectorAll("*")].flatMap((element) => {
      const style = getComputedStyle(element);
      if (style.display === "none" || element.closest(".sr-only")) return [];
      const words = (element.textContent ?? "").slice(0, 60);
      const hides = (overflow: string) => /hidden|clip/.test(overflow);
      return [
        ...(hides(style.overflowX) && element.scrollWidth > element.clientWidth + 1
          ? [`sideways: ${words}`]
          : []),
        ...(hides(style.overflowY) && element.scrollHeight > element.clientHeight + 1
          ? [`below: ${words}`]
          : []),
      ];
    }),
  );

/** The rendered width of an element, in CSS pixels. */
export async function widthOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  return box.width;
}

/**
 * By geometry, for each part after the first of a line of parts joined by
 * dots (#684): its dot shows only where the part before it is on the same
 * line, and then sits between the two. A part draws its dot as a `.meta-dot`
 * or, as a flex item of the line, in a `::before` that is out in the gap
 * before it; a `::before` in the part's own text counts as shown, and not
 * between. `clips` is whether the row cuts off what sticks out of it: the dot
 * of a part that starts a row is hidden by that, not by where it is.
 */
export async function dotsOf(line: Locator) {
  return line.evaluate((element) => {
    const row = element.getBoundingClientRect();
    const clips = ["clip", "hidden"].includes(getComputedStyle(element).overflowX);
    const parts: Element[] = [];
    const collect = (parent: Element) => {
      for (const child of parent.children) {
        const { display, position } = getComputedStyle(child);
        if (display === "contents") collect(child);
        else if (display !== "none" && position !== "absolute" && child.tagName !== "UL")
          parts.push(child);
      }
    };
    collect(element);
    return parts.slice(1).map((part, index) => {
      const before = parts[index]?.getBoundingClientRect();
      const here = part.getBoundingClientRect();
      const dot = part.querySelector(":scope > .meta-dot")?.getBoundingClientRect();
      const pseudo = getComputedStyle(part, "::before");
      const inText = !dot && pseudo.content !== "none" && pseudo.position !== "absolute";
      const glyphCentre = dot
        ? dot.left + dot.width / 2
        : inText
          ? here.left + 1
          : here.left - Number.parseFloat(pseudo.width) / 2;
      return {
        clips,
        sameLine: before !== undefined && Math.abs(before.top - here.top) < 2,
        shown: inText || glyphCentre > row.left + 4,
        between:
          !inText &&
          before !== undefined &&
          glyphCentre >= before.right - 1 &&
          glyphCentre <= here.left + 1,
      };
    });
  });
}

/**
 * What copying the selected `within` (the whole row when left out) of a line
 * of parts puts on the clipboard as plain text, read from a copy event of our
 * own so the computer's clipboard is left alone; `taken` is whether the app
 * answered it, as it does for a selection across parts.
 */
export async function copyFrom(line: Locator, within?: string) {
  return line.evaluate((element, selector) => {
    const range = document.createRange();
    range.selectNodeContents((selector && element.querySelector(selector)) || element);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    const data = new DataTransfer();
    const event = new ClipboardEvent("copy", {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(event);
    return { text: data.getData("text/plain"), taken: event.defaultPrevented };
  }, within);
}

/**
 * No line of parts joined by dots starts or ends with a dot: a part's dot is
 * there only beside the part before it, and the row clips the rest. Returns
 * whether some part started a row, so a test can say it wrapped.
 */
export async function expectDotsBetweenParts(line: Locator): Promise<boolean> {
  let wrapped = false;
  for (const dot of await dotsOf(line)) {
    expect(dot.clips).toBe(true);
    expect(dot.shown).toBe(dot.sameLine);
    if (dot.shown) expect(dot.between).toBe(true);
    if (!dot.sameLine) wrapped = true;
  }
  expect((await line.innerText()).trimEnd().endsWith("·")).toBe(false);
  return wrapped;
}

/**
 * Checks where the window's first group's tabs start, 10px in as in every
 * group, room for the shown tab's left foot: from the card's left edge on
 * macOS, where the sidebar's button sits in the sidebar's header beside the
 * traffic lights; on Windows and Linux from that button, which starts the
 * strip there (SidebarToggle) 8px in, with its own 6px after it.
 */
export async function expectFirstTabAtCardStart(window: Page, firstTab: Locator): Promise<void> {
  const card = await window.getByTestId("card").boundingBox();
  const tab = await firstTab.boundingBox();
  if (!card || !tab) throw new Error("The card or its first tab isn't visible.");
  const toggle = window.getByTestId("tab-strip").first().getByTestId("sidebar-toggle");
  if (process.platform === "darwin") {
    await expect(toggle).toHaveCount(0);
    expect(tab.x - card.x).toBeCloseTo(10, 0);
    return;
  }
  const button = await toggle.boundingBox();
  if (!button) throw new Error("The sidebar's button isn't at the start of the strip.");
  expect(button.x - card.x).toBeCloseTo(8, 0);
  expect(tab.x - (button.x + button.width)).toBeCloseTo(16, 0);
}

/**
 * Chooses `item` (its test ID) in the menu of the Note's conversation's name, in `scope`, as a
 * person does: the name pressed, then the item (#3765).
 */
export async function fromConversationMenu(
  window: Page,
  scope: Locator,
  item: string,
): Promise<void> {
  const menu = await openConversationMenu(window, scope);
  await pointAndClick(window, menu.getByTestId(item));
}

/** Opens the conversation's name menu in `scope` as a person does, and returns it. */
export async function openConversationMenu(window: Page, scope: Locator): Promise<Locator> {
  const menu = scope.getByTestId("conversation-menu");
  // While a request runs, the box opened upward grows with each step it shows, its name moving up
  // under a press: pressed again until it opens, until the box keeps still as it grows (#3765).
  await expect(async () => {
    if (!(await menu.isVisible())) {
      await motionSettled(window);
      await pointAndClick(window, scope.getByTestId("conversation-name").first());
    }
    await expect(menu.getByRole("menuitem").first()).toBeVisible({ timeout: 2000 });
  }).toPass();
  return menu;
}

/**
 * The Note's input box `box` as it shows on screen (#3900): the words and Send (or Stop) share a
 * row with nothing else; the Note's chip, the model and the mode share one row under it, the mode
 * ending where Send ends; the AI's line, while there is one, has 12px above it and 8px between it
 * and the words; and everything stays inside the outline. While a request runs in another Note,
 * its chip shows "Working in “" and the start of that Note's name, the model's name given way
 * first.
 */
export async function expectInputRows(box: Locator): Promise<void> {
  const { frame, head, line, words, send, about, scope, agent, model, mode, working } =
    await box.evaluate((element) => {
      const edges = (found: Element) => {
        const rect = found.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
      };
      const at = (selector: string) => {
        const found = element.querySelector(selector);
        if (!found) return null;
        const rect = edges(found);
        return rect.bottom > rect.top ? rect : null;
      };
      return {
        frame: edges(element),
        head: at('[data-testid="note-ask-top"]'),
        line: at('[data-testid="note-ask-top"] [data-testid="note-ask-pill"]'),
        words: at('[data-testid="note-ask-input"]'),
        send: at('[data-testid="note-ask-send"], [data-testid="note-ask-stop"]'),
        about: at(
          '[data-testid="note-ask-note-chip"], [data-testid="note-ask-quote"], [data-testid="note-ask-working-note"]',
        ),
        scope: at('[data-testid="note-ask-scope-chip"]'),
        agent: at('[data-testid="note-ask-agent"], [data-testid="note-ask-agent-only"]'),
        model: at('[data-testid="note-ask-model"], [data-testid="note-ask-model-only"]'),
        mode: at('[data-testid="note-ask-mode-choice"]'),
        working: (() => {
          const name = element.querySelector('[data-testid="note-ask-working-note"] .truncate');
          if (!name) return null;
          const text = name.firstChild;
          if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error("The chip has no words.");
          const said = text.textContent ?? "";
          const open = said.indexOf("“");
          // Its words through the opening quote, and three letters of the running Note's name.
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, Math.min(said.length, open + 4));
          const pen = document.createElement("canvas").getContext("2d");
          if (!pen) throw new Error("No canvas to measure the ellipsis with.");
          const look = getComputedStyle(name);
          pen.font = `${look.fontStyle} ${look.fontWeight} ${look.fontSize} ${look.fontFamily}`;
          const room = name.getBoundingClientRect().right - pen.measureText("…").width;
          const modelName = element.querySelector(
            '[data-testid="note-ask-model"] .note-ask-model-name',
          );
          return {
            shown: open >= 0 && range.getBoundingClientRect().right <= room + 0.5,
            cut: name.scrollWidth > name.clientWidth,
            modelName: modelName ? modelName.getBoundingClientRect().width : 0,
          };
        })(),
      };
    });
  if (!words || !send || !about) throw new Error("The Note's input isn't on screen.");
  if (working) {
    expect(working.shown, "“Working in” and the start of the running Note's name").toBe(true);
    if (working.cut) {
      expect(working.modelName, "the model's name gives way first").toBeLessThanOrEqual(0.5);
    }
  }
  const middle = (rect: { top: number; bottom: number }) => (rect.top + rect.bottom) / 2;
  expect(send.top, "Send is on the words' row").toBeLessThan(words.bottom);
  expect(send.bottom, "Send is on the words' row").toBeGreaterThan(words.top);
  expect(send.left - words.right, "the words reach Send").toBeLessThanOrEqual(8);
  const typed = Math.max(words.bottom, send.bottom);
  const row1 = [about, scope].filter((rect) => rect !== null);
  const row2 = [agent, model, mode].filter((rect) => rect !== null);
  const under = [...row1, ...row2];
  const twoRows = Boolean(row2[0] && row2[0].top >= about.bottom - 0.5);
  if (twoRows) {
    expect(Boolean(scope || working), "two rows only with a scope chip or working chip").toBe(true);
    for (const rect of row1) {
      expect(rect.top, "nothing else is on the words' row").toBeGreaterThanOrEqual(typed - 0.5);
      expect(
        Math.abs(middle(rect) - middle(about)),
        "first row under the words",
      ).toBeLessThanOrEqual(1);
    }
    if (scope)
      expect(scope.left, "the scope chip after the Note chip").toBeGreaterThanOrEqual(about.right);
    const row1Bottom = Math.max(...row1.map((rect) => rect.bottom));
    const anchor2 = row2[0];
    if (anchor2) {
      for (const rect of row2) {
        expect(rect.top, "second row under the first row").toBeGreaterThanOrEqual(row1Bottom - 0.5);
        expect(
          Math.abs(middle(rect) - middle(anchor2)),
          "controls share the second row",
        ).toBeLessThanOrEqual(1);
      }
    }
    if (model && agent) {
      expect(model.left, "the model after the AI name").toBeGreaterThanOrEqual(agent.right);
    }
    if (mode) {
      if (model || agent) {
        expect(mode.left, "the mode last").toBeGreaterThanOrEqual((model ?? agent)?.right ?? 0);
      }
      expect(
        Math.abs(mode.right - send.right),
        "the mode ends where Send ends",
      ).toBeLessThanOrEqual(1);
    }
  } else {
    for (const rect of under) {
      expect(rect.top, "nothing else is on the words' row").toBeGreaterThanOrEqual(typed - 0.5);
      expect(Math.abs(middle(rect) - middle(about)), "one row under the words").toBeLessThanOrEqual(
        1,
      );
    }
    if (scope)
      expect(scope.left, "the scope chip after the Note chip").toBeGreaterThanOrEqual(about.right);
    if (agent) {
      expect(agent.left, "the AI name after the chip").toBeGreaterThanOrEqual(
        (scope ?? about).right,
      );
    }
    if (model) {
      expect(model.left, "the model after the AI name").toBeGreaterThanOrEqual(
        (agent ?? scope ?? about).right,
      );
    }
    if (mode) {
      expect(mode.left, "the mode last").toBeGreaterThanOrEqual(
        (model ?? agent ?? scope ?? about).right,
      );
      expect(
        Math.abs(mode.right - send.right),
        "the mode ends where Send ends",
      ).toBeLessThanOrEqual(1);
    }
  }
  for (const rect of [line, words, send, ...under].filter((each) => each !== null)) {
    expect(rect.left, "inside the outline").toBeGreaterThan(frame.left + 1);
    expect(rect.right, "inside the outline").toBeLessThan(frame.right - 1);
    expect(rect.bottom, "inside the outline").toBeLessThan(frame.bottom - 1);
  }
  if (head && line) {
    expect(Math.abs(line.top - head.top - 12), "12px above the AI's line").toBeLessThanOrEqual(1);
    expect(Math.abs(words.top - line.bottom - 8), "8px under the AI's line").toBeLessThanOrEqual(1);
  }
}

/**
 * Checks a round Send/Stop button (`.note-ask-round`): 28px disk, 14px icon, centred on the first
 * text line's height, flush with the box's 10px right padding, and keeping a 32px hit area.
 */
export async function expectRoundButton(
  box: Locator,
  buttonTestId: string,
  inputTestId: string,
): Promise<void> {
  const metrics = await box.evaluate(
    (element, { btnId, fieldId }) => {
      const button = element.querySelector<HTMLElement>(`[data-testid="${btnId}"]`);
      const field = element.querySelector<HTMLElement>(`[data-testid="${fieldId}"]`);
      const icon = button?.querySelector<SVGElement>("svg");
      if (!button || !field || !icon) return null;
      const boxRect = element.getBoundingClientRect();
      const borderRight = Number.parseFloat(getComputedStyle(element).borderRightWidth);
      const btnRect = button.getBoundingClientRect();
      const fieldRect = field.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      const cx = btnRect.left + btnRect.width / 2;
      const cy = btnRect.top + btnRect.height / 2;
      const hitsAt = (x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return hit === button || Boolean(hit && button.contains(hit));
      };
      return {
        width: btnRect.width,
        height: btnRect.height,
        borderRadius: getComputedStyle(button).borderRadius,
        iconWidth: iconRect.width,
        iconHeight: iconRect.height,
        centerDiff: Math.abs(cy - (fieldRect.top + fieldRect.height / 2)),
        rightGap: boxRect.right - borderRight - btnRect.right,
        hitArea32:
          hitsAt(cx, btnRect.top - 1.5) &&
          hitsAt(cx, btnRect.bottom + 1.5) &&
          hitsAt(btnRect.left - 1.5, cy) &&
          hitsAt(btnRect.right + 1.5, cy),
      };
    },
    { btnId: buttonTestId, fieldId: inputTestId },
  );
  expect(metrics).not.toBeNull();
  expect(metrics?.width).toBeCloseTo(28, 0.5);
  expect(metrics?.height).toBeCloseTo(28, 0.5);
  expect(metrics?.borderRadius).toBe("14px");
  expect(metrics?.iconWidth).toBeCloseTo(14, 0.5);
  expect(metrics?.iconHeight).toBeCloseTo(14, 0.5);
  expect(metrics?.centerDiff ?? 99).toBeLessThanOrEqual(1);
  expect(metrics?.rightGap ?? 99).toBeCloseTo(10, 0.5);
  expect(metrics?.hitArea32, `${buttonTestId} keeps 32px hit area`).toBe(true);
}

/**
 * The middle of what shows of an element, inside the window and everything that clips it, as its
 * offset from the element's top left, and whether all of it shows; null when none of it does.
 */
function shownMiddle(target: Locator): Promise<{ x: number; y: number; whole: boolean } | null> {
  return target.evaluate(
    (element) =>
      new Promise<{ x: number; y: number; whole: boolean } | null>((resolve) => {
        const watch = new IntersectionObserver(([entry]) => {
          watch.disconnect();
          if (!entry) return resolve(null);
          const own = entry.boundingClientRect;
          if (own.width === 0 || own.height === 0) {
            return resolve({ x: own.width / 2, y: own.height / 2, whole: true });
          }
          const shown = entry.intersectionRect;
          if (!entry.isIntersecting || shown.width < 1 || shown.height < 1) return resolve(null);
          resolve({
            x: shown.left + shown.width / 2 - own.left,
            y: shown.top + shown.height / 2 - own.top,
            whole: shown.width >= own.width - 1 && shown.height >= own.height - 1,
          });
        });
        watch.observe(element);
      }),
  );
}

/**
 * Slides the mouse onto an element, in steps, as a person does, and clicks it:
 * with the left button, or the right to open its menu.
 */
export async function pointAndClick(
  window: Page,
  target: Locator,
  {
    button = "left",
    modifiers = [],
  }: {
    button?: "left" | "right" | "middle";
    modifiers?: readonly ("ControlOrMeta" | "Shift")[];
  } = {},
): Promise<void> {
  // A scroll into view can settle a frame or two later (a tab strip rests on whole tabs, which
  // may undo part of it), so scroll once and aim where it comes to rest, as a person would.
  // A list that redraws as the click begins swaps the element for an equal one: look again.
  let scrolled = false;
  let scrolledAgain = false;
  let centered = false;
  let box: Awaited<ReturnType<Locator["boundingBox"]>> = null;
  let aim = { x: 0, y: 0 };
  await expect(async () => {
    if (!scrolled) {
      // The selection menu is placed beside its words inside the window: scrolling the page
      // under it would carry its anchor, and the menu with it, so there is nothing to bring in.
      const inSelectionMenu = await target.evaluate(
        (element) => element.closest(".viewer-selection-menu") !== null,
      );
      if (!inSelectionMenu) await target.scrollIntoViewIfNeeded();
      scrolled = true;
    }
    const held = await target.evaluate(async (element) => {
      const at = element.getBoundingClientRect();
      const off = at.right <= 0 || at.bottom <= 0 || at.left >= innerWidth || at.top >= innerHeight;
      if (off) return "off";
      const read = () => {
        const at = element.getBoundingClientRect();
        return `${Math.round(at.left)} ${Math.round(at.top)} ${Math.round(at.width)} ${Math.round(at.height)}`;
      };
      const first = read();
      for (let frame = 0; frame < 3; frame++) {
        await new Promise((next) => requestAnimationFrame(next));
        if (read() !== first) return false;
      }
      return true;
    });
    if (held === "off") {
      // Drawn again somewhere out of the window: the next look brings it back.
      scrolled = false;
      throw new Error("The element is out of the window.");
    }
    if (!held) throw new Error("The element is still moving.");
    // A card of the User's AI takes no press for a moment after it shows (#3942): a person reads it first.
    if (await target.evaluate((element) => element.closest("[data-answers-wait]") !== null))
      throw new Error("The card's answers don't take a press yet.");
    // What scrolls it can cut most of it away, as the tab strip, resting on whole tabs, can undo
    // the scroll that brought a tab in (#1741): a person brings it in again, and presses what shows.
    const shown = await shownMiddle(target);
    if (!shown || (!shown.whole && !scrolledAgain)) {
      if (shown) scrolledAgain = true;
      scrolled = false;
      throw new Error("What scrolls the element cuts it: it is brought into view again.");
    }
    aim = shown;
    // Scrolled only just into view, it may lie under what floats at the view's edge, such as the
    // check's badge at a page's foot: a person scrolls it out from under that, once, before pressing.
    const covered =
      !centered &&
      (await target.evaluate((element, aim) => {
        if (element.closest(".viewer-selection-menu")) return false;
        const at = element.getBoundingClientRect();
        const hit = document.elementFromPoint(at.left + aim.x, at.top + aim.y);
        return hit !== null && !element.contains(hit) && !hit.contains(element);
      }, aim));
    if (covered) {
      centered = true;
      await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
      throw new Error("Something lies over the element: it is brought to the middle of its view.");
    }
    box = await target.boundingBox();
    if (!box) throw new Error("The element isn't visible.");
  }).toPass();
  if (!box) throw new Error("The element isn't visible.");
  const { x: left, y: top } = box;
  let x = left + aim.x;
  let y = top + aim.y;
  await window.mouse.move(x, y, { steps: 8 });
  // A line that arrives at a Note's foot while the pointer travels moves what is above it: the
  // person looks again, and aims where the element now is.
  const now = await target.boundingBox();
  if (now && (Math.abs(now.x + aim.x - x) > 1 || Math.abs(now.y + aim.y - y) > 1)) {
    x = now.x + aim.x;
    y = now.y + aim.y;
    await window.mouse.move(x, y, { steps: 4 });
  }
  for (const key of modifiers) await window.keyboard.down(key);
  try {
    await window.mouse.click(x, y, { button });
  } finally {
    for (const key of modifiers.toReversed()) await window.keyboard.up(key);
  }
}

/**
 * The Note's Check button (#3794) in the tab strip of the Note in front, or of the strip in
 * `scope`: "Check 2" while sentences wait, then "Checking… 1 of 2", then what the check found.
 */
export function noteCheck(scope: Page | Locator): Locator {
  return scope.getByTestId("note-check-place").getByTestId("note-check").first();
}

/** The same Check on the line above the Note's input that says what the User's AI just wrote. */
export function noteCheckOnLine(scope: Page | Locator): Locator {
  return scope.getByTestId("note-check-line").getByTestId("note-check").first();
}

/**
 * Checks the Note in front, as a person does: one press on its Check button while it reads
 * "Check N" (#3794). It returns once the press is made; the run's end is the spec's to wait for.
 */
export async function checkNote(window: Page, scope: Page | Locator = window): Promise<void> {
  const button = noteCheck(scope);
  await expect(button).toHaveAttribute("data-state", "check");
  await motionSettled(window);
  await pointAndClick(window, button);
}

/**
 * Checks what changed in the Note in front since its whole check, as a person does: its Check
 * button keeps the check's verdict then, so the press is the check card's quiet Check N new
 * (#3840). It returns the card once the press is made; the run's end is the spec's to wait for.
 */
export async function checkChanged(window: Page): Promise<Locator> {
  const card = await checkCard(window);
  const again = card.getByTestId("check-card-again");
  await expect(again).toBeVisible();
  await pointAndClick(window, again);
  return card;
}

/**
 * A Mind's Checks card (#909): open already, as a question opens it, or opened from ⌘K's Checks
 * once a run in `scope` has ended. Not from the Check button while its Note is in front: its press
 * checks whenever sentences wait, and the count a change makes lands a moment later, so the button
 * can turn to Check under the pointer.
 */
export async function checkCard(
  window: Page,
  scope: Page | Locator = window,
  { stopTimeout = 10_000 }: { stopTimeout?: number } = {},
): Promise<Locator> {
  const card = window.getByTestId("check-card");
  if (!(await card.isVisible())) {
    await expect(scope.getByTestId("note-check-stop")).toHaveCount(0, { timeout: stopTimeout });
    const mindInFront = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="mind-tab"][aria-selected="true"]',
    );
    // ⌘K's Checks is the Note's in front of the focused group: with something else there, the
    // Note's own tab is pressed first, as a person goes back to the Note.
    if ((await mindInFront.count()) === 0) {
      await pointAndClick(
        window,
        window
          .locator(
            '[data-testid="tab-group"]:has([data-testid="note-check-place"]) [data-testid="mind-tab"][aria-selected="true"]',
          )
          .first(),
      );
      await expect(mindInFront).toHaveCount(1);
    }
    // ⌘K over text selected in a Note adds a link: the caret goes to the selection's end first.
    const selected = await window.evaluate(() => {
      const selection = document.getSelection();
      const editable = document.activeElement?.closest('[contenteditable="true"]');
      return selection !== null && !selection.isCollapsed && editable != null;
    });
    if (selected) await window.keyboard.press("ArrowRight");
    const chinese = (await window.evaluate(() => document.documentElement.lang)) === "zh-CN";
    // The card's old name still finds its command, now named Checks (#2831).
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(chinese ? "说法和引用" : "Claims and Citations");
    await pointAndClick(
      window,
      window
        .getByTestId("palette-item")
        .filter({ hasText: chinese ? "核对结果" : "Checks" })
        .first(),
    );
  }
  await expect(card).toBeVisible();
  // It grows from the Check button: a click while it moves could land on the page behind.
  await motionSettled(window);
  return card;
}

/** What moved in a layout shift no recent input caused: its owner's test id, and its box before and after. */
export interface ShiftedPart {
  testId: string;
  /** Inside the check card, the card's own box aside. */
  inCard: boolean;
  from: [number, number, number, number];
  to: [number, number, number, number];
}

/**
 * Starts collecting the layout shifts the browser draws that no recent input caused, as the feel
 * check counts them; the function it gives back stops and says what moved.
 */
export async function watchShifts(window: Page): Promise<() => Promise<ShiftedPart[]>> {
  await window.evaluate(() => {
    type Entry = {
      hadRecentInput: boolean;
      sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
    };
    const holder = globalThis as unknown as {
      shifted: ShiftedPart[];
      shifting?: PerformanceObserver;
      keepShifts(entries: PerformanceEntryList): void;
    };
    const box = (rect: DOMRectReadOnly): [number, number, number, number] => [
      Math.round(rect.x),
      Math.round(rect.y),
      Math.round(rect.width),
      Math.round(rect.height),
    ];
    holder.shifted = [];
    holder.shifting?.disconnect();
    holder.keepShifts = (entries) => {
      for (const entry of entries as unknown as Entry[]) {
        if (entry.hadRecentInput) continue;
        for (const source of entry.sources) {
          const element =
            source.node instanceof Element ? source.node : (source.node?.parentElement ?? null);
          holder.shifted.push({
            testId: element?.closest("[data-testid]")?.getAttribute("data-testid") ?? "",
            inCard: element?.closest(".check-card") != null && !element.matches(".check-card"),
            from: box(source.previousRect),
            to: box(source.currentRect),
          });
        }
      }
    };
    holder.shifting = new PerformanceObserver((list) => holder.keepShifts(list.getEntries()));
    holder.shifting.observe({ type: "layout-shift" });
  });
  return () =>
    window.evaluate(() => {
      const holder = globalThis as unknown as {
        shifted: ShiftedPart[];
        shifting?: PerformanceObserver;
        keepShifts(entries: PerformanceEntryList): void;
      };
      // What the browser drew but has not delivered yet.
      if (holder.shifting) holder.keepShifts(holder.shifting.takeRecords());
      holder.shifting?.disconnect();
      return holder.shifted;
    });
}

/**
 * Drags an element horizontally by `dx` CSS pixels, as a person grabs it: a
 * few pixels off its centre (a divider is a 1px rule with a wider strip to
 * grab), after sliding the mouse there.
 */
export async function dragBy(window: Page, handle: Locator, dx: number): Promise<void> {
  await motionSettled(window);
  const box = await handle.boundingBox();
  if (!box) throw new Error("The drag handle isn't visible.");
  const x = box.x + box.width / 2 - 3;
  const y = box.y + box.height / 2;
  await window.mouse.move(x - 30, y);
  await window.mouse.move(x, y, { steps: 6 });
  await window.mouse.down();
  await window.mouse.move(x + dx, y, { steps: 5 });
  await window.mouse.up();
}

/**
 * Drags a tab as a person does: slides onto it, presses, slides to (x, y) in
 * small steps, then, once `whileHeld` has looked at what the drag shows, lets go.
 */
export async function dragTabTo(
  window: Page,
  tab: Locator,
  to: { x: number; y: number },
  whileHeld?: () => Promise<void>,
): Promise<void> {
  const box = await tab.boundingBox();
  if (!box) throw new Error("The tab isn't visible.");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await window.mouse.move(x - 20, y + 30);
  await window.mouse.move(x, y, { steps: 5 });
  await window.mouse.down();
  try {
    await window.mouse.move(to.x, to.y, { steps: 16 });
    await whileHeld?.();
  } finally {
    await window.mouse.up();
  }
}

/**
 * Moves the mouse as a person does onto a Block's handle: onto the Block's
 * first line, then left across the margin in small steps (not a jump, which
 * would skip the margin in between), and returns the handle.
 */
export async function slideToHandle(window: Page, block: Locator): Promise<Locator> {
  const text = await block.boundingBox();
  if (!text) throw new Error("The Block isn't visible.");
  const y = text.y + Math.min(text.height, 28) / 2;
  await window.mouse.move(text.x + 8, y, { steps: 4 });
  const handle = window.getByTestId("block-menu");
  await expect(handle).toBeVisible();
  const grip = await handle.boundingBox();
  if (!grip) throw new Error("The block handle isn't visible.");
  await window.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 12 });
  await expect(handle).toBeVisible();
  return handle;
}

/**
 * Drags a Block by its handle, as a person does: slide onto the handle, press,
 * move straight up or down the margin to the top of `target`, and let go.
 */
export async function dragBlock(window: Page, block: Locator, target: Locator): Promise<void> {
  const handle = await slideToHandle(window, block);
  const grip = await handle.boundingBox();
  const to = await target.boundingBox();
  if (!grip || !to) throw new Error("The handle or the target isn't visible.");
  const x = grip.x + grip.width / 2;
  await window.mouse.down();
  await window.mouse.move(x, to.y + 4, { steps: 12 });
  await window.mouse.up();
}

/**
 * The whole box is used for layout checks. The endpoints stay on the first and last lines
 * when the words wrap, including across inline marks.
 */
export async function wordsBox(line: Locator, words: string, nth = 1) {
  const box = await line.evaluate(
    (element, wanted) => {
      const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
      const all = texts.map((text) => text.data).join("");
      let at = -1;
      for (let found = 0; found < wanted.nth; found++) at = all.indexOf(wanted.words, at + 1);
      if (at < 0) return null;
      /** The text and offset `offset` characters in; an end falls at the end of a text, a start at the next. */
      const place = (offset: number, end: boolean) => {
        let start = 0;
        for (const text of texts) {
          if (offset < start + text.length || (end && offset === start + text.length)) {
            return { text, offset: offset - start };
          }
          start += text.length;
        }
        return null;
      };
      const from = place(at, false);
      const to = place(at + wanted.words.length, true);
      if (!from || !to) return null;
      const range = element.ownerDocument.createRange();
      range.setStart(from.text, from.offset);
      range.setEnd(to.text, to.offset);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
      const first = rects[0];
      const last = rects.at(-1);
      if (!first || !last) return null;
      const rect = range.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        y: rect.top + rect.height / 2,
        start: { x: first.left, y: first.top + first.height / 2 },
        end: { x: last.right, y: last.top + last.height / 2 },
      };
    },
    { words, nth },
  );
  if (!box) throw new Error(`"${words}" isn't in the line.`);
  return box;
}

/**
 * Returns once ProseMirror has settled its selection with the page after the editor got the
 * focus. 20 ms after the focus it puts its own selection back into the page if the page's has
 * moved since, which undoes a key pressed in those 20 ms (⌘A, End). Called after the focus, a
 * 21 ms timer runs after the one ProseMirror set then.
 */
export const afterEditorFocus = (window: Page) =>
  window.evaluate(() => new Promise((done) => setTimeout(done, 21)));

/** Gives the editor the focus, and waits as `afterEditorFocus` says. */
export async function focusEditor(window: Page, editor: Locator): Promise<void> {
  await editor.focus();
  await afterEditorFocus(window);
}

/**
 * Finds a point to click that clears a prior selection and closes any floating selection menu
 * without landing on the menu itself, an undo pill, or another control (#1741). Every returned
 * point is at least 12 px from the drag's press point `(start.x + 1, start.y)` because the editor
 * counts presses within 10 px and half a second as one multi-click (in a table cell, a triple
 * click turns the retry into a cell selection instead of a text drag).
 */
async function slideSelectDismissPoint(
  line: Locator,
  start: { x: number; y: number },
): Promise<{ x: number; y: number } | null> {
  return line.evaluate((element, origin) => {
    const blocked =
      '[data-testid="selection-menu"], .selection-menu-frame, [data-testid="viewer-selection-menu"], [data-testid="undo-pill"], button, a, input, textarea, [role^="menuitem"], [data-comment-id], [data-footnote-id], [data-citation-id]';
    const editor = element.closest('[contenteditable="true"]');
    const container =
      element.closest(
        '[data-testid="mind-scroller"], [data-testid="viewer"], [data-testid="mind-pane"]',
      ) ?? document.body;
    const cRect = container.getBoundingClientRect();
    const lRect = element.getBoundingClientRect();
    const menu = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="selection-menu"], [data-testid="viewer-selection-menu"]',
      ),
    ]
      .map((node) => node.getBoundingClientRect())
      .find((rect) => rect.width > 0 && rect.height > 0);
    const pressX = origin.x + 1;
    const pressY = origin.y;
    const candidates: { x: number; y: number }[] = [{ x: origin.x - 12, y: origin.y }];
    if (menu) {
      candidates.push(
        { x: menu.right + 8, y: origin.y },
        { x: menu.left - 8, y: origin.y },
        { x: lRect.left + 4, y: menu.top - 8 },
        { x: lRect.left + 4, y: menu.bottom + 8 },
      );
    }
    const clampedY = Math.min(cRect.bottom - 8, Math.max(cRect.top + 8, origin.y));
    candidates.push({ x: cRect.left + 8, y: clampedY }, { x: cRect.right - 8, y: clampedY });

    const clearIn = (point: { x: number; y: number }, within: Element) => {
      if (Math.hypot(point.x - pressX, point.y - pressY) < 12) return false;
      if (
        point.x < cRect.left + 2 ||
        point.x > cRect.right - 2 ||
        point.y < cRect.top + 2 ||
        point.y > cRect.bottom - 2
      ) {
        return false;
      }
      const hit = document.elementFromPoint(point.x, point.y);
      return hit !== null && within.contains(hit) && hit.closest(blocked) === null;
    };
    if (editor) {
      const inEditor = candidates.find((point) => clearIn(point, editor));
      if (inEditor) return inEditor;
    }
    return candidates.find((point) => clearIn(point, container)) ?? null;
  }, start);
}

/**
 * Selects `words` in a line of text as a person does with the mouse: slides to
 * the first letter, presses, slides along to the end of them and lets go. With
 * `to`, the drag goes on to the end of other words, in a line further down.
 */
export async function slideSelect(
  window: Page,
  line: Locator,
  words: string,
  to?: { line: Locator; words: string },
): Promise<void> {
  // On a busy machine a drag can stop a letter short or auto-scroll into another paragraph; a
  // retry clears the selection at a point outside any floating menu and at least 12 px from the
  // drag's press point (the editor counts presses within 10 px and 500 ms as one multi-click),
  // or waits past the multi-click window instead of clicking nearer (#1741).
  let tries = 0;
  await expect(async () => {
    let dismiss: { x: number; y: number } | null = null;
    if (tries++ > 0) {
      const prior = await wordsBox(line, words);
      dismiss = await slideSelectDismissPoint(line, prior.start);
      if (dismiss) {
        await window.mouse.click(dismiss.x, dismiss.y);
      } else {
        await window.evaluate(() => getSelection()?.removeAllRanges());
        await window.waitForTimeout(600);
      }
      await window.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    }
    const box = await wordsBox(line, words);
    const start = box.start;
    if (dismiss && Math.hypot(dismiss.x - (start.x + 1), dismiss.y - start.y) < 12) {
      await window.waitForTimeout(600);
    }
    const end = to ? (await wordsBox(to.line, to.words)).end : box.end;
    await window.mouse.move(start.x - 6, start.y, { steps: 4 });
    await window.mouse.move(start.x + 1, start.y, { steps: 2 });
    await window.mouse.down();
    await window.mouse.move(end.x - 1, end.y, { steps: 12 });
    await window.mouse.up();
    // After a drag, ProseMirror puts its selection back into the page in a task queued as the
    // mouse comes up; a key pressed before that task runs is undone by it. This waits for it.
    await window.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
    if (!to) expect(await window.evaluate(() => getSelection()?.toString())).toBe(words);
  }).toPass();
}

/**
 * Waits until the cursor is in the text of the Mind the User is in: a new
 * Mind's text comes a moment after the Mind, and only then can it be typed in.
 */
export async function enterContent(window: Page): Promise<void> {
  await expect(frontMind(window).getByTestId("mind-editor")).toBeFocused();
}

/**
 * Waits until a Mind's text has the focus and ProseMirror has finished taking
 * it. 20 ms after the focus it puts its own selection back into the page if
 * the page's differs, which undoes a key that moved the page's selection just
 * before. A timer started now with the same delay runs after that check.
 */
export async function focusSettled(window: Page, editor: Locator): Promise<void> {
  await expect(editor).toBeFocused();
  await window.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

/**
 * Arms a check that the Mind made next shows with its text already focused: when an editor
 * that wasn't there appears, it reads where the focus is. `newEditorShownFocused` reads what
 * it saw.
 */
export async function watchNewEditorFocus(window: Page): Promise<void> {
  await window.evaluate(() => {
    const state: { focused: boolean | null } = { focused: null };
    (window as unknown as { newEditorFocus?: typeof state }).newEditorFocus = state;
    const known = new WeakSet<Element>(document.querySelectorAll('[data-testid="mind-editor"]'));
    const observer = new MutationObserver(() => {
      const fresh = [...document.querySelectorAll('[data-testid="mind-editor"]')].find(
        (each) => !known.has(each),
      );
      if (!fresh) return;
      observer.disconnect();
      state.focused = fresh.contains(document.activeElement);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

/** Whether the new Mind's text had the focus as its editor first showed; null until it has shown. */
export function newEditorShownFocused(window: Page): Promise<boolean | null> {
  return window.evaluate(
    () =>
      (window as unknown as { newEditorFocus?: { focused: boolean | null } }).newEditorFocus
        ?.focused ?? null,
  );
}

/** The words of the sentences the User keeps as their own view, in the Mind's order. */
export const keptWords = (editor: Locator) =>
  editor.evaluate((dom) => {
    const kept: string[] = [];
    (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
      const marked = node.marks.some((each) => each.type.name === "claimCheck" && each.attrs.kept);
      if (node.isText && marked) kept.push(node.text ?? "");
    });
    return kept;
  });

/** The page of the Mind the User is in, in the group they are in. */
export const frontMind = (window: Page) =>
  window.locator('[data-testid="tab-group"][data-focused] [data-testid="mind-pane"]:visible');

/** The example Note's item in All (open All first, with `openAll`). */
export const exampleRow = (window: Page) =>
  allPage(window).locator('[data-kind="note"][data-example], [data-kind="meeting"][data-example]');

/** Home is the tab in front and the sidebar's Home row is the page the User is on. */
export async function expectHomeInFront(window: Page): Promise<void> {
  await expect(window.getByTestId("home")).toBeVisible();
  await expect(window.getByTestId("home-tab")).toHaveAttribute("aria-selected", "true");
  await expect(window.getByTestId("sidebar-home")).toHaveAttribute("aria-current", "page");
}

/** An example Note is the Note in front, as the first run's setup leaves it once it ends (#3791). */
export async function expectExampleInFront(window: Page, group?: ExampleGroup): Promise<void> {
  await expect(frontMind(window)).toBeVisible();
  const mindId = await frontMind(window).getAttribute("data-mind-id");
  const groups: readonly ExampleGroup[] = group
    ? [group]
    : ["credit", "papers", "reports", "contracts", "meetings"];
  const examples = await window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const results = await Promise.all(wanted.map((each) => bridge.getExamples(each)));
    return results.map((each) => each.mindId).filter((id): id is string => id !== null);
  }, groups);
  expect(mindId).not.toBeNull();
  expect(examples).toContain(mindId);
}

/** Opens the example Note from All, as a User does who looks for it there. */
export async function openExample(window: Page): Promise<void> {
  await openAll(window);
  // The first example made, the credit paper: All lists the last opened first.
  const mindId = await window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getExamples())
        .mindId,
  );
  const row = mindId ? allItemByKey(window, `mind:${mindId}`) : exampleRow(window).first();
  await pointAndClick(window, row.getByTestId("all-open"));
  await expect(frontMind(window)).toBeVisible();
}

/** Lets the Documents an app launched with `holdReading` holds back be read (#3906). */
export async function releaseReading(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const hold = (globalThis as { incarnamindReading?: { release(): void } }).incarnamindReading;
    if (!hold) throw new Error("The app wasn't launched with holdReading.");
    hold.release();
  });
}

/** The name of the Mind the User is in, as its tab shows it. */
export const frontMindName = (window: Page) =>
  window.locator(
    '[data-testid="tab-group"][data-focused] [data-testid="mind-tab"][aria-selected="true"] [data-testid="tab-title"]',
  );

/** The ⋯ button at the top right of the Mind's page in view (#908); one Mind in view only. */
export const pageMenuButton = (window: Page) => window.locator('[data-testid="page-menu"]:visible');

/** Opens the page's ⋯ menu with the mouse, and returns it. */
export async function openPageMenu(window: Page): Promise<Locator> {
  await pointAndClick(window, pageMenuButton(window));
  const menu = window.locator('[data-testid="page-actions"]:visible');
  await expect(menu).toBeVisible();
  return menu;
}

/** Opens a Note group's ⋯ menu and clicks Split view (#4189). */
export async function splitFromPageMenu(window: Page, scope?: Locator): Promise<void> {
  const host = scope ?? window;
  await pointAndClick(window, host.locator('[data-testid="page-menu"]:visible').first());
  const menu = host.locator('[data-testid="page-actions"]:visible').first();
  await expect(menu).toBeVisible();
  await pointAndClick(window, menu.getByTestId("page-split"));
}

/** Opens a Note group's ⋯ menu and toggles Show/Hide conversation (#4189). */
export async function toggleConversationFromPageMenu(window: Page, scope?: Locator): Promise<void> {
  const host = scope ?? window.locator('[data-testid="tab-group"][data-focused]');
  await pointAndClick(window, host.locator('[data-testid="page-menu"]:visible').first());
  const menu = host.locator('[data-testid="page-actions"]:visible').first();
  await expect(menu).toBeVisible();
  await pointAndClick(window, menu.getByTestId("page-conversation"));
}

/** The language the window shows, for a command's label typed into ⌘K. */
const windowLanguage = async (window: Page): Promise<"en" | "zh-CN"> =>
  (await window.evaluate(() => document.documentElement.lang)) === "zh-CN" ? "zh-CN" : "en";

/**
 * Opens ⌘K, types `>label` and waits for the row of command `id`; the row is then the one Enter
 * runs. Nothing is clicked: a click on a row would leave the pointer over the page, where a mark's
 * hover card opens under it after 120 ms and takes the next click (#1741).
 */
async function commandRow(window: Page, id: string, label: string): Promise<Locator> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(`>${label}`);
  const row = window.getByTestId("palette").locator(`[data-key="command:${id}"]`);
  await expect(row).toBeVisible();
  return row;
}

/** Runs the row `commandRow` found, with Enter, and waits for ⌘K to close. */
async function enterCommand(window: Page, row: Locator): Promise<void> {
  await expect(row).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("palette")).toBeHidden();
}

/**
 * Turns on "Show every check result" for the Note in view (#3358), from ⌘K as the User does: every
 * checked sentence shows its mark again, for a spec about a mark that only shows so. Once on, ⌘K
 * offers to hide them instead, so it is left as it is.
 */
export async function showEveryCheckResult(window: Page): Promise<void> {
  const language = await windowLanguage(window);
  const label = translate(language, "checks.everyResult.show.command");
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(`>${label}`);
  const palette = window.getByTestId("palette");
  const row = palette.locator('[data-key="command:mind.everyCheckResult"]');
  await expect(row.or(palette.getByTestId("palette-empty"))).toBeVisible();
  if ((await row.count()) > 0 && (await row.textContent())?.includes(label)) {
    await enterCommand(window, row);
    return;
  }
  // Already on, as markShownFor finds it when a mark still reads quiet, which lags the setting by
  // a render: the command reads "hide". English still lists it for the "show" label, since its
  // words hold both; Chinese lists nothing (#1741).
  await window.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  const hide = translate(language, "checks.everyResult.hide.command");
  expect(await paletteOffers(window, "mind.everyCheckResult", hide)).toBe(1);
}

/**
 * Shows every check result first when `mark` shows only so (#3358): for a spec about the card of a
 * Supported sentence, which the User opens from its mark with every result shown.
 */
export async function markShownFor(window: Page, mark: Locator): Promise<void> {
  if ((await mark.getAttribute("data-quiet")) !== null) await showEveryCheckResult(window);
  await expect(mark).toBeVisible();
}

/**
 * The More › submenu of an object's menu that is open, opened with a click on its row, as a person
 * opens it. Its items sit beside the menu, not inside it.
 */
export async function openMoreMenu(window: Page, menu: Locator): Promise<Locator> {
  const prefix = ((await menu.getAttribute("data-testid")) ?? "").replace(/-actions$/, "");
  await pointAndClick(window, menu.getByTestId(`${prefix}-more`));
  const more = window.locator(`[data-testid="${prefix}-more-menu"]:visible`);
  await expect(more).toBeVisible();
  return more;
}

/** Look › The Word file's look or Plain note, in a Word Note's ⋯ menu beside Style. */
export async function chooseLook(window: Page, look: "word" | "plain"): Promise<void> {
  const menu = await openPageMenu(window);
  await pointAndClick(window, menu.getByTestId(`look-${look}`));
  await expect(menu).toBeHidden();
}

/** "Show word count while writing", from ⌘K: the count is hidden until then. */
export async function showCountWhileWriting(window: Page): Promise<void> {
  await runCommandNamed(window, "mind.countShown", "page.countShown.command");
}

/** Runs a command from ⌘K, typing its name in the window's language and pressing Enter. */
export async function runCommandNamed(window: Page, id: string, name: MessageKey): Promise<void> {
  const label = translate(await windowLanguage(window), name);
  const row = await commandRow(window, id, label);
  await expect(row).toContainText(label);
  await enterCommand(window, row);
}

/** Renames the Mind the User is in from its tab, as a person does: double-click, a name, Enter. */
export async function renameInTab(window: Page, name: string): Promise<void> {
  await frontMindName(window).dblclick();
  const field = window.locator(
    '[data-testid="tab-group"][data-focused] [data-testid="tab-rename"]',
  );
  await expect(field).toBeFocused();
  await field.fill(name);
  await field.press("Enter");
  await expect(frontMindName(window)).toHaveText(name);
}

/**
 * Names the Mind the User is in, as Rename does, leaving its text and the
 * cursor as they are: a Mind's page has no title field (#908).
 */
export async function nameMind(window: Page, name: string): Promise<void> {
  // The tab changes before its page does: a Mind just opened is the tab's.
  const tab = window.locator(
    '[data-testid="tab-group"][data-focused] [data-testid="mind-tab"][aria-selected="true"]',
  );
  const mindId =
    (await tab.count()) > 0
      ? await tab.getAttribute("data-mind-id")
      : await frontMind(window).getAttribute("data-mind-id");
  if (!mindId) throw new Error("No Mind is in front.");
  await (await coreOf(window)).evaluate(
    (core, named) => core.renameMind(named.mindId, named.name),
    {
      mindId,
      name,
    },
  );
  await expect(frontMindName(window)).toHaveText(name);
}

/** Hides or shows the sidebar with its button, as a person does: in the sidebar's header or the tab strip. */
export async function setSidebarShown(window: Page, shown: boolean): Promise<void> {
  const toggle = window.getByTestId("sidebar-toggle");
  await pointAndClick(window, toggle);
  await expect(toggle).toHaveAttribute("aria-expanded", shown ? "true" : "false");
}

/** Moves the cursor to the start of the text as the system does: ⌘↑ on macOS, where ⌘Home doesn't. */
export const pressTextStart = (window: Page) =>
  window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");

/**
 * Puts the cursor at the end of a line of text as a person does: slides to
 * the right of its words and clicks there (Home and End don't move the
 * cursor on macOS).
 */
export async function clickEndOf(window: Page, line: Locator): Promise<void> {
  const box = await line.boundingBox();
  if (!box) throw new Error("The line isn't visible.");
  const x = box.x + box.width - 4;
  const y = box.y + box.height - 10;
  await window.mouse.move(x, y, { steps: 6 });
  await window.mouse.click(x, y);
  // A key pressed next acts where the editor's cursor is: wait until it is in the line.
  await expect
    .poll(() =>
      line.evaluate((element) => {
        const root = element.closest(".ProseMirror") as (Element & { editor?: Editor }) | null;
        const view = root?.editor?.view;
        if (!view) return false;
        const { from, empty } = view.state.selection;
        const at = view.domAtPos(from).node;
        return empty && element.contains(at);
      }),
    )
    .toBe(true);
}

/** Slides the mouse onto an element, in steps, as a person does, and leaves it there: returns where. */
/** The box of a locator, failing when it isn't visible. */
export async function center(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  return box;
}

export async function pointAt(window: Page, target: Locator): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  const point = { x: box.x + Math.min(box.width / 2, 40), y: box.y + box.height / 2 };
  await window.mouse.move(point.x, point.y, { steps: 8 });
  return point;
}

/**
 * Drags `from` onto `to` as a person does: slides onto it, presses, slides onto `to` and rests
 * there while `whileOver` looks at what the drag shows, then lets go.
 */
export async function dragOnto(
  window: Page,
  from: Locator,
  to: Locator,
  whileOver?: () => Promise<void>,
): Promise<void> {
  await pointAt(window, from);
  await window.mouse.down();
  try {
    const point = await pointAt(window, to);
    // A hand never rests quite still: during a drag the page hears where it is at the next move.
    await window.mouse.move(point.x + 2, point.y);
    await whileOver?.();
  } finally {
    await window.mouse.up();
  }
}

/** Presses Tab, or Shift+Tab if `target` comes before the focus, until `target` has the focus. */
export async function tabTo(window: Page, target: Locator, max = 40): Promise<void> {
  const key = (await target.evaluate((element) => {
    const focused = document.activeElement;
    return (
      focused !== null &&
      focused !== document.body &&
      (focused.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
    );
  }))
    ? "Shift+Tab"
    : "Tab";
  for (let step = 0; step < max; step++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await window.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

/**
 * An estimate's price says where it comes from through the app's shared tip (#1257). Tab reaches the
 * price, backwards from `next`, the control after it, and the tip shows `words` at once, drawn above
 * whatever it opens over, a sheet or a card; Esc puts away only the tip, so the focus stays on the
 * price. Where nothing focusable follows the price, pass no `next` and the price takes the focus
 * directly. The price has no native title, which would be a second tip.
 */
export async function expectEstimateTip(
  window: Page,
  price: Locator,
  words: RegExp,
  next?: Locator,
): Promise<void> {
  await expect(price).not.toHaveAttribute("title", /.+/);
  if (next) {
    await next.focus();
    await window.keyboard.press("Shift+Tab");
  } else {
    await price.focus();
  }
  await expect(price).toBeFocused();
  const tip = window.getByRole("tooltip");
  await expect(tip).toHaveText(words);
  await motionSettled(window);
  await expect
    .poll(() =>
      tip.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return top !== null && element.contains(top);
      }),
    )
    .toBe(true);
  await window.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await expect(price).toBeFocused();
}

/**
 * Whether the focused control shows DESIGN.md's ring: a solid 2px accent outline, its own or,
 * for the main button of a sidebar row, its row's.
 */
export const focusRingShows = (window: Page) =>
  window.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element) return false;
    const probe = document.createElement("span");
    probe.style.color = "var(--color-accent)";
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const rings = (holder: Element | null) => {
      if (!holder) return false;
      const style = getComputedStyle(holder);
      return (
        style.outlineStyle === "solid" &&
        Number.parseFloat(style.outlineWidth) >= 2 &&
        style.outlineColor === accent
      );
    };
    return (
      element.matches(":focus-visible") &&
      (rings(element) || (element.matches(".row-main") && rings(element.closest(".group"))))
    );
  });

/**
 * Types a name through an input method: the composition is open, its Enter
 * (the one that picks a candidate) changes nothing, and the next Enter saves.
 */
export async function typeWithInputMethod(
  window: Page,
  field: Locator,
  name: string,
): Promise<void> {
  const session = await window.context().newCDPSession(window);
  try {
    await session.send("Input.imeSetComposition", {
      text: "xinming",
      selectionStart: 7,
      selectionEnd: 7,
    });
    await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    await expect(field).toBeVisible();
    await session.send("Input.insertText", { text: name });
    await expect(field).toHaveValue(name);
  } finally {
    await session.detach();
  }
  await window.keyboard.press("Enter");
}

/** Sets the sidebar's width, as dragging its edge does (165 is the narrowest), and waits for it. */
export async function setSidebarWidth(window: Page, width: number): Promise<void> {
  await window.evaluate((sidebarWidth) => {
    const windowId = new URLSearchParams(globalThis.location.search).get("window") ?? "main";
    return (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.changeLayout(
      windowId,
      { type: "sidebar", width: sidebarWidth },
    );
  }, width);
  await expect
    .poll(async () => (await window.getByTestId("sidebar").boundingBox())?.width)
    .toBeCloseTo(width, 0);
}

/**
 * Sizes the assistant as a person does from the keyboard: on its resize line, ← widens and →
 * narrows, 10px a press and 50px with Shift. It presses them all without waiting, so `width` must
 * be a whole number of presses away.
 */
export async function sizeAssistant(window: Page, width: number): Promise<void> {
  const assistant = window.getByTestId("assistant");
  const widthNow = () => assistant.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  const now = await widthNow();
  const key = width > now ? "ArrowLeft" : "ArrowRight";
  const distance = Math.abs(width - now);
  await window.getByTestId("assistant-resize").focus();
  for (let press = 0; press < Math.floor(distance / 50); press++) {
    await window.keyboard.press(`Shift+${key}`);
  }
  for (let press = 0; press < (distance % 50) / 10; press++) await window.keyboard.press(key);
  await expect.poll(widthNow).toBe(width);
}

export interface TableSample {
  status: string | null;
  top: number;
  button: string | null;
}

/** From now until `stopSamples`, once a frame, the table and button of the next Answer to be asked. */
export const startSamples = (window: Page) =>
  window.evaluate(() => {
    const holder = globalThis as unknown as { samples: TableSample[]; sampling: boolean };
    holder.samples = [];
    holder.sampling = true;
    const asked = document.querySelectorAll("[data-testid=assistant-answer]").length;
    const sample = () => {
      const answer = document.querySelectorAll("[data-testid=assistant-answer]")[asked];
      const frame = answer?.querySelector(".tableWrapper");
      const text = answer?.querySelector("[data-testid=assistant-answer-text]");
      if (answer && frame && text) {
        const button = answer.querySelector("[data-testid=answer-open-table]");
        holder.samples.push({
          status: answer.getAttribute("data-status"),
          top: frame.getBoundingClientRect().top - text.getBoundingClientRect().top,
          button: button ? (button.getAttribute("aria-disabled") ?? "false") : null,
        });
      }
      if (holder.sampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

export const stopSamples = (window: Page) =>
  window.evaluate(() => {
    const holder = globalThis as unknown as { samples: TableSample[]; sampling: boolean };
    holder.sampling = false;
    return holder.samples;
  });

/** What the foot of a `.scroll-fade` frame shows (#2616); the numbers are px, and `fade` is 0 when none is drawn. */
export interface FootFade {
  /** The frame says content lies below its foot (`data-more-after`). */
  marked: boolean;
  fade: number;
  foot: number;
  /** The fade's `position`, and where it ends: the foot when it is drawn as it should be. */
  position: string;
  fadeBottom: number | null;
  scrollHeight: number;
  /** The text line the foot cuts in two, with the line height its element sets. */
  cut: { top: number; bottom: number; lineHeight: number } | null;
  last: number;
}

/**
 * Scrolls a `.scroll-fade` frame until its foot barely cuts a line of `text`, with only a tenth of
 * it below: the next line down, or at the frame's end the last one above. A line cut that little
 * is the one a short fade leaves sharp.
 */
export const cutALineAtFoot = (frame: Locator, text: string) =>
  frame.evaluate((element, selector) => {
    const foot = element.getBoundingClientRect().bottom;
    const edges: number[] = [];
    for (const holder of element.querySelectorAll(selector)) {
      const words = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
      for (let node = words.nextNode(); node; node = words.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0 && rect.height > 0) edges.push(rect.top + rect.height * 0.9);
        }
      }
    }
    const below = edges.filter((edge) => edge > foot);
    const nearest = below.length > 0 ? Math.min(...below) : Math.max(...edges);
    if (!Number.isFinite(nearest)) throw new Error("The frame holds no line of text.");
    element.scrollTop += nearest - foot;
  }, text);

/** What the foot of a `.scroll-fade` frame shows now, for the lines of `text` in it. */
export const footFadeOf = (frame: Locator, text: string): Promise<FootFade> =>
  frame.evaluate((element, selector) => {
    const foot = element.getBoundingClientRect().bottom;
    const edge = getComputedStyle(element, "::after");
    let cut: FootFade["cut"] = null;
    let last = Number.NEGATIVE_INFINITY;
    for (const holder of element.querySelectorAll(selector)) {
      const words = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
      for (let node = words.nextNode(); node; node = words.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width === 0 || rect.height === 0) continue;
          last = Math.max(last, rect.bottom);
          if (rect.top < foot - 0.5 && rect.bottom > foot + 0.5 && node.parentElement) {
            cut = {
              top: rect.top,
              bottom: rect.bottom,
              lineHeight: Number.parseFloat(getComputedStyle(node.parentElement).lineHeight),
            };
          }
        }
      }
    }
    // A pseudo-element has no box to measure: a real element with its positioning stands in.
    let fadeBottom: number | null = null;
    if (edge.display !== "none") {
      const stand = document.createElement("div");
      stand.style.cssText = `position: ${edge.position}; bottom: ${edge.bottom}; display: block; height: ${edge.height}; margin-top: ${edge.marginTop};`;
      element.append(stand);
      fadeBottom = stand.getBoundingClientRect().bottom;
      stand.remove();
    }
    return {
      marked: element.hasAttribute("data-more-after"),
      fade: edge.display === "none" ? 0 : Number.parseFloat(edge.height),
      foot,
      position: edge.position,
      fadeBottom,
      scrollHeight: element.scrollHeight,
      cut,
      last,
    };
  }, text);

/** The assistant's Answers (#201), in the conversation it shows. */
export const assistantAnswers = (window: Page) =>
  window.getByTestId("assistant").getByTestId("assistant-answer");

/**
 * The assistant's own word that the next Answer in a conversation has stopped streaming: the
 * core's `answer.finished` (done or stopped) or `answer.failed`, with the Answer's id, for one
 * that wasn't there before (`known`), not one in a Mind (#1741). A rendered status can lag the
 * stream on a loaded runner, so a spec waits for this, and names the Answer by the id it gives.
 */
const answerEnded = (window: Page, known: readonly string[]) =>
  window.evaluate(
    (before) =>
      new Promise<{ answerId: string; status: string }>((ended) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const stops: (() => void)[] = [];
        const end = (answerId: string, status: string) => {
          for (const stop of stops) stop();
          ended({ answerId, status });
        };
        stops.push(
          bridge.on("answer.finished", ({ answerId, mindId, status }) => {
            if (mindId === null && !before.includes(answerId)) end(answerId, status);
          }),
          bridge.on("answer.failed", ({ answerId, mindId }) => {
            if (mindId === null && !before.includes(answerId)) end(answerId, "failed");
          }),
        );
      }),
    known,
  );

/**
 * Asks a Question as a person does: ⌘J, the words, Enter. It is asked in the
 * assistant's conversation (#201); resolves with its Answer there once the assistant says its
 * stream ended, the page shows it done, and its sentences are judged (#2311). The scripted model streams a word every
 * 60 ms, so a wide table takes about 7 s on a quiet computer, and a loaded runner took more than
 * twice the old 15 s ceiling (#1651).
 */
export async function askInAssistant(
  window: Page,
  question: string,
  { timeout = 45_000 }: { timeout?: number } = {},
): Promise<Locator> {
  const answers = assistantAnswers(window);
  const before = await answers.evaluateAll((all) =>
    all.map((element) => element.getAttribute("data-answer-id") ?? ""),
  );
  const ended = answerEnded(window, before).catch(() => ({ answerId: "", status: "closed" }));
  await window.keyboard.press("ControlOrMeta+j");
  await expect(window.getByTestId("composer-input")).toBeFocused();
  await window.keyboard.type(question);
  await window.keyboard.press("Enter");
  const questions = window.getByTestId("assistant").getByTestId("assistant-question");
  await expect(questions.last()).toContainText(question);
  await expect(answers).toHaveCount(before.length + 1);
  const answer = answers.last();
  // The assistant's own word that the stream ended, not the page's, which can lag it on a
  // loaded runner (#1741), and the Answer that word names, by its id: a re-render, another
  // Answer or a placeholder can't stand in for it.
  const end = await ended;
  const endedHere = end.answerId
    ? window
        .getByTestId("assistant")
        .locator(`[data-testid="assistant-answer"][data-answer-id="${end.answerId}"]`)
    : answer;
  await expect(endedHere).toHaveAttribute(
    "data-status",
    end.status === "closed" ? "done" : end.status,
    { timeout },
  );
  await expect(endedHere.locator('[data-testid="citation"][data-check="checking"]')).toHaveCount(
    0,
    { timeout },
  );
  return answer;
}

/** Gives the Citations of an Answer in the assistant a check (#96 will produce them for real). */
export const setCheck = (answer: Locator, patch: { check: string; verdict?: string | null }) =>
  answer.getByTestId("assistant-answer-text").evaluate((dom, attributes) => {
    const { view } = (dom as unknown as { editor: Editor }).editor;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name !== "citation") return true;
      view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attributes }));
      return false;
    });
  }, patch);

/** The tiny MCP server the core tests use: `lookup_tide` is read-only, `book_boat` isn't. */
const TIDE_SERVER = resolve(__dirname, "../tests/fixtures/mcp-server.mjs");

/**
 * Saves a chat provider through the core's bridge as it was left when
 * choosing it wasn't yet the consent (ADR-0022): nothing allowed, so the
 * first Question asks.
 */
export async function saveProviderUnasked(
  window: Page,
  input: SaveChatProviderInput,
): Promise<void> {
  await window.evaluate(
    async ({ provider, flows }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const saved = await bridge.saveChatProvider(provider);
      const service = (await bridge.listChatProviders()).find(
        (each) => each.id === saved.id,
      )?.service;
      if (service) for (const flow of flows) await bridge.revokeConsent(flow, service.id);
    },
    { provider: input, flows: CHOSEN_PROVIDER_FLOWS },
  );
}

/** Adds the tiny server as a Connector through the core's bridge, waits until it's ready, and returns its id. */
export async function addTideConnector(window: Page): Promise<string> {
  return window.evaluate(
    async ({ node, server }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const connector = await bridge.addConnector({ name: "Tides", command: node, args: [server] });
      for (let tries = 0; tries < 300; tries++) {
        const found = (await bridge.listConnectors()).find((each) => each.id === connector.id);
        if (found?.state === "ready") return connector.id;
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error("The Connector didn't get ready.");
    },
    { node: process.execPath, server: TIDE_SERVER },
  );
}

/**
 * Unfolds an Answer's steps in the assistant (#391) with the mouse, unless
 * they are open, and returns their timeline: the reasoning, the searches,
 * the Skills and Connector calls it made, and the check.
 */
export async function openSteps(window: Page, answer: Locator): Promise<Locator> {
  const toggle = answer.getByTestId("answer-steps");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await pointAndClick(window, toggle);
  const timeline = answer.getByTestId("answer-timeline");
  await expect(timeline).toBeVisible();
  return timeline;
}

/**
 * Adds an Answer in the assistant to the Mind in focus, at its cursor (or
 * end), with the mouse, as a person keeps one (#201), and waits until it is in
 * and its wash has ended: the redraw that ends it undoes a key or click that
 * moved the selection a moment before, as ProseMirror rewrites the page's
 * selection from its own.
 */
export async function addToNote(window: Page, answer: Locator): Promise<void> {
  await pointAt(window, answer.getByTestId("assistant-answer-text"));
  // A Citation marker under the pointer opens its card over the Answer's foot: let it close
  // before aiming at the button, as a person does, or the card takes the click.
  await window.mouse.move(0, 0);
  await expect(window.getByTestId("citation-card")).toHaveCount(0);
  await pointAndClick(window, answer.getByTestId("answer-add"));
  await expect(answer.getByTestId("answer-added")).toBeVisible();
  await expect(window.locator(".block-just-added")).toHaveCount(0);
}

export type MindChild = Y.XmlElement | Y.XmlText | string;

/** A node as the editor stores it in a Mind's Yjs document; strings are its text. */
export function mindNode(
  name: string,
  attributes: Record<string, unknown>,
  children: MindChild[] = [],
): Y.XmlElement {
  const element = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, value as string);
  }
  element.insert(
    0,
    children.map((child) => (typeof child === "string" ? new Y.XmlText(child) : child)),
  );
  return element;
}

/** Blocks as one Yjs update, to apply to a Mind (`applyMindUpdate`), as an edit from another device arrives. */
export function blocksUpdate(blocks: Y.XmlElement[]): Uint8Array {
  const doc = new Y.Doc();
  doc.getXmlFragment("blocks").insert(0, blocks);
  return Y.encodeStateAsUpdate(doc);
}

/**
 * A Block of a Note as the editor stores it: a heading, a paragraph (with its check, as the core
 * keeps one), or where a tab starts (#3414).
 */
export type NoteBlock =
  | { heading: string; level: number }
  | { text: string; check?: Record<string, unknown> }
  | { tab: string };

/** A Note of these Blocks, made through the core as another device's edit arrives; its id. */
export async function writeNote(
  window: Page,
  title: string,
  blocks: readonly NoteBlock[],
  { folderId = null }: { folderId?: string | null } = {},
): Promise<string> {
  const doc = new Y.Doc();
  doc.getXmlFragment("blocks").push(
    blocks.map((block) => {
      const id = crypto.randomUUID();
      if ("tab" in block) return mindNode("noteTab", { id, title: block.tab });
      // Stored as the editor stores them: a heading's level is a number.
      if ("heading" in block)
        return mindNode("heading", { id, level: block.level }, [block.heading]);
      const text = new Y.XmlText();
      text.insert(0, block.text, block.check ? { claimCheck: block.check } : {});
      return mindNode("paragraph", { id }, [text]);
    }),
  );
  const update = Array.from(Y.encodeStateAsUpdate(doc));
  return window.evaluate(
    async ([name, change, folder]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name, folderId: folder });
      await core.applyMindUpdate(mind.id, new Uint8Array(change));
      await core.closeMind(mind.id);
      return mind.id;
    },
    [title, update, folderId] as const,
  );
}

/** A Block of a Mind as Minds held them before Questions went to the assistant (#201). */
export type BlockFromBefore =
  | { note: string }
  | { heading: string }
  | {
      question: string;
      answer: string;
      /** The Answer failed, as one asked with no reachable model is stored (#763). */
      failed?: { errorKind: string; errorMessage: string; providerId: string; modelId: string };
    };

/**
 * Makes a Mind as one written before Questions were asked in the assistant
 * (#201) holds them: its Questions and Answers in the note, among its Notes.
 * Made through the core's bridge, in the stored shape. Returns its id.
 */
export async function mindWrittenBefore(
  window: Page,
  title: string,
  blocks: BlockFromBefore[],
): Promise<string> {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("blocks");
  const element = (
    type: string,
    text: string,
    attributes: Record<string, number> = {},
    id: string = crypto.randomUUID(),
  ) => {
    const node = new Y.XmlElement(type);
    node.setAttribute("id", id);
    // Stored as the editor stores them: a heading's level is a number.
    for (const [key, value] of Object.entries(attributes)) {
      node.setAttribute(key, value as unknown as string);
    }
    if (text) node.insert(0, [new Y.XmlText(text)]);
    return node;
  };
  for (const block of blocks) {
    if ("note" in block) fragment.push([element("paragraph", block.note)]);
    else if ("heading" in block) fragment.push([element("heading", block.heading, { level: 2 })]);
    else {
      const questionId = crypto.randomUUID();
      const question = element("question", block.question, {}, questionId);
      const answer = new Y.XmlElement("answer");
      answer.setAttribute("id", crypto.randomUUID());
      answer.setAttribute("questionId", questionId);
      answer.setAttribute("status", block.failed === undefined ? "done" : "failed");
      if (block.failed) {
        answer.setAttribute("errorKind", block.failed.errorKind);
        answer.setAttribute("errorMessage", block.failed.errorMessage);
        answer.setAttribute("providerId", block.failed.providerId);
        answer.setAttribute("modelId", block.failed.modelId);
      }
      answer.insert(0, [element("paragraph", block.answer)]);
      fragment.push([question, answer]);
    }
  }
  const update = Array.from(Y.encodeStateAsUpdate(doc));
  return window.evaluate(
    async ([name, change]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name });
      await core.applyMindUpdate(mind.id, new Uint8Array(change));
      await core.closeMind(mind.id);
      return mind.id;
    },
    [title, update] as const,
  );
}

/**
 * Stubs the window's clipboard, so a test can read what Copy wrote and the
 * computer's own clipboard stays as it was. `copied()` gives it, by type.
 */
export async function stubClipboard(window: Page) {
  await window.evaluate(() => {
    const copied: Record<string, string> = {};
    (globalThis as { copied?: unknown }).copied = copied;
    navigator.clipboard.write = async (items: ClipboardItem[]) => {
      for (const item of items) {
        for (const type of item.types) copied[type] = await (await item.getType(type)).text();
      }
    };
  });
  return () =>
    window.evaluate(() => (globalThis as { copied?: Record<string, string> }).copied ?? {});
}

/** A fresh, empty data folder. Remove it with `removeDataFolder`. */
export const createDataFolder = () => mkdtemp(join(tmpdir(), "incarnamind-smoke-"));

/**
 * The folder that holds the Notes' conversations' folders of the data folder `dataDir`, for an app
 * launched with the home folder `home`: in its application-data folder, as for any data folder
 * the app is pointed at.
 */
export const conversationsOf = (dataDir: string, home: string): string => {
  const appData = appDataFolder(process.platform, home, homeEnv(home));
  return ownAiFolders(dataDir, { isDefault: false, appData }).conversations;
};

/**
 * Makes `dataDir` a data folder an earlier version started: its database, with the workspace its
 * first start made, so the next launch isn't the first (#3758).
 */
export function startedBefore(dataDir: string): void {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    migrate(db);
    ensureWorkspace(db, () => new Date().toISOString());
  } finally {
    db.close();
  }
}

const traced = new WeakSet<BrowserContext>();

/** Whether the app this window is in keeps a trace, which holds the arguments of every call. */
export const isTraced = (window: Page): boolean => traced.has(window.context());

/** Where the trace of the app on `dataDir` is kept, once it has closed. */
export const tracePath = (dataDir: string): string =>
  test.info().outputPath(`trace-${basename(dataDir)}.zip`);

/**
 * Makes closing the app, by the test or by `removeDataFolder`, first keep its window as it is
 * and its trace with the test's results; the video is finished by the close itself.
 */
async function keepOnClose(app: ElectronApplication, dataDir: string): Promise<void> {
  await app.context().tracing.start({ screenshots: true, snapshots: true });
  traced.add(app.context());
  const close = app.close.bind(app);
  let kept = false;
  app.close = async () => {
    if (!kept) {
      kept = true;
      const info = test.info();
      const window = app.windows()[0];
      if (window) {
        const path = info.outputPath(`app-window-${basename(dataDir)}.png`);
        const shot = await window.screenshot({ path }).catch(() => undefined);
        if (shot) await info.attach("app-window", { path, contentType: "image/png" });
      }
      await app
        .context()
        .tracing.stop({ path: tracePath(dataDir) })
        .catch((error: unknown) => console.warn(`The app's trace was not kept: ${error}`));
    }
    return close();
  };
}

/** Closes an app, and kills it if it hasn't quit in 10 s, so one stuck app can't hold up the worker. */
async function closeOrKill(app: ElectronApplication): Promise<void> {
  const quit = app.close().catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const stuck = new Promise<"stuck">((resolve) => {
    timer = setTimeout(() => resolve("stuck"), 10_000);
  });
  try {
    if ((await Promise.race([quit, stuck])) === "stuck") await forceQuit(app);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Removes a data folder, after closing an app the test left open on it. If
 * the test failed, a screenshot of that app's window as the test left it is
 * kept first, as app-window.png with the test's results, which CI uploads
 * (Playwright's own screenshots and traces leave an Electron app's window out).
 * A test whose app logged an uncaught main-process error fails here. A failed test whose app's
 * process ended before the test closed it says how (`describeEarlyExit`).
 */
export async function removeDataFolder(dataDir: string): Promise<void> {
  const info = test.info();
  if (info.status !== info.expectedStatus) await settleEarlyExit(dataDir);
  const ended = describeEarlyExit(dataDir);
  if (ended && info.status !== info.expectedStatus) {
    info.annotations.push({ type: "app-ended", description: ended });
    await info.attach("app-ended", { body: ended, contentType: "text/plain" });
    console.error(`${info.title}\n${ended}`);
  }
  for (const [app, folder] of [...openApps]) {
    if (folder !== dataDir) continue;
    const window = app.windows()[0];
    if (!KEEP_ARTIFACTS && info.status !== info.expectedStatus && window) {
      const path = info.outputPath("app-window.png");
      const shot = await window.screenshot({ path }).catch(() => undefined);
      if (shot) await info.attach("app-window", { path, contentType: "image/png" });
    }
    await closeOrKill(app);
    openApps.delete(app);
  }
  // The app's log goes with a failed test's traces: what happened on CI's machine is gone after.
  const log = join(dataDir, "logs", "incarnamind.log");
  const uncaught: string[] = [];
  if (existsSync(log)) {
    if (info.status !== info.expectedStatus) {
      await info.attach("app-log", { path: log, contentType: "text/plain" });
    }
    // A test-driven app logs an uncaught main-process error and goes on (#1741), so the test
    // that saw one fails here: an error in product code must not pass every spec silently.
    uncaught.push(...uncaughtLogLines(dataDir));
  }
  await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  if (uncaught.length > 0) {
    throw new Error(`The app's main process threw an uncaught error:\n${uncaught.join("\n")}`);
  }
}

/** The core's bridge in the page, for a test to set things up or read them: `(await coreOf(window)).evaluate(...)`. */
export const coreOf = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

/** How many Checkpoints the Note made last has, as its History lists them. */
export async function checkpointsOfNewestNote(window: Page): Promise<number> {
  return (await coreOf(window)).evaluate(async (core) => {
    const [mind] = (await core.listMinds()).toSorted((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    return mind ? (await core.listCheckpoints(mind.id)).checkpoints.length : 0;
  });
}

/**
 * What the core holds that a change to a Mind, Document, Folder, Tag, Linked folder or Recently
 * deleted touches, as plain data: a test compares it before and after, through the bridge and not
 * the screen. Dates are left out, as a change taken back is stamped again, and so is where a
 * Document's automatic tagging is, which moves on by itself when a Document changes Folder.
 */
export async function coreState(window: Page): Promise<unknown> {
  return (await coreOf(window)).evaluate(async (core) => {
    const [minds, documents, library, tags, linkedFolders, deleted, canvases] = await Promise.all([
      core.listMinds(),
      core.listDocuments(),
      core.getLibrary(),
      core.listTags(),
      core.listLinkedFolders(),
      core.listDeleted(),
      core.listCanvases(),
    ]);
    // A Document's highlights and notes (#327), so a change to one is seen and taken back.
    const annotations = await Promise.all(
      documents.map(async (document) => [document.id, await core.listAnnotations(document.id)]),
    );
    const state = {
      minds,
      documents,
      folders: library.groups,
      assignments: library.assignments,
      tags,
      linkedFolders,
      deleted,
      canvases,
      annotations: Object.fromEntries(annotations),
    };
    const progress = ["tagging", "taggingError"];
    return JSON.parse(
      JSON.stringify(state, (key, value) =>
        key.endsWith("At") || progress.includes(key) ? undefined : value,
      ),
    );
  });
}

/**
 * The commands a menu holds, in order, with its rules as "—": the menu's items by their test ids,
 * which are the commands' IDs.
 */
export async function menuCommands(menu: Locator): Promise<string[]> {
  await expect(menu).toBeVisible();
  // Its items draw a moment after the popover shows.
  await expect(menu.getByRole("menuitem").first()).toBeVisible();
  // A toggle's item (menuitemcheckbox) is an item as any other; a rule is "—".
  return menu.evaluate((element) =>
    Array.from(element.children).map((child) =>
      child.getAttribute("role")?.startsWith("menuitem")
        ? (child.getAttribute("data-testid") ?? "")
        : "—",
    ),
  );
}

/** Clicks the empty top padding of the sidebar's rows, so the focus isn't in text and ⌘Z goes to the app's changes. */
export async function leaveText(window: Page): Promise<void> {
  const box = await window.getByTestId("sidebar-rows").boundingBox();
  if (!box) throw new Error("The sidebar isn't showing.");
  // The top padding: the foot moves as the footer's lines come and go, and a click meant to
  // leave the text must never land on a row or the undo line.
  await window.mouse.move(box.x + box.width / 2, box.y + 4, { steps: 8 });
  await window.mouse.down();
  await window.mouse.up();
}

/**
 * Waits for the tab strip's row to stand still. A Note's sentences are counted 300 ms after the
 * last key, and the Check that then comes into the row can cost Export its word (#3765): a person
 * aims at Export once it has settled.
 */
async function stripSettled(window: Page): Promise<void> {
  let last = "";
  let same = 0;
  await expect
    .poll(
      async () => {
        const now = await window.evaluate(() =>
          [...document.querySelectorAll('[data-testid="tab-strip"] button')]
            .map((each) => {
              const box = each.getBoundingClientRect();
              return `${Math.round(box.left)},${Math.round(box.width)}`;
            })
            .join(" "),
        );
        same = now === last ? same + 1 : 0;
        last = now;
        return same;
      },
      { intervals: [200] },
    )
    .toBeGreaterThanOrEqual(2);
}

/**
 * Exports the Mind in the shown tab from Export's menu: in `format`, or in the
 * one it lists first, the last one used.
 */
export async function exportFromMenu(window: Page, format?: ExportFormat): Promise<void> {
  await stripSettled(window);
  const menu = window.getByTestId("export-menu");
  const more = pageMenuButton(window);
  // A strip too tight for Export keeps it in the Note's ⋯ (#3765).
  const button = window.locator('[data-testid="export-mind"]:visible');
  const throughMore = (await button.count()) === 0;
  if (!throughMore) await pointAndClick(window, button);
  else {
    await pointAndClick(window, more);
    await pointAndClick(window, window.getByTestId("mind.exportMenu"));
  }
  await expect(menu).toBeVisible();
  // Through the ⋯, it opens under the ⋯.
  if (throughMore) {
    await expect
      .poll(async () => {
        const [at, box] = [await more.boundingBox(), await menu.boundingBox()];
        return (
          !!at &&
          !!box &&
          box.y >= at.y + at.height - 1 &&
          box.x <= at.x + at.width &&
          box.x + box.width >= at.x
        );
      })
      .toBe(true);
  }
  if (!format) {
    await pointAndClick(window, menu.getByRole("menuitem").first());
    return;
  }
  const item = window.getByTestId(`export-as-${format}`);
  if ((await menu.getByTestId(`export-as-${format}`).count()) === 0) {
    await pointAndClick(window, menu.getByTestId("export-more"));
    await expect(window.getByTestId("export-more-menu")).toBeVisible();
  }
  await pointAndClick(window, item);
}

/** Export's More formats › menu for the Mind in the shown tab, opened as a person opens it. */
export async function openExportMore(window: Page): Promise<Locator> {
  await stripSettled(window);
  await pointAndClick(window, window.getByTestId("export-mind"));
  const menu = window.getByTestId("export-menu");
  await expect(menu).toBeVisible();
  await pointAndClick(window, menu.getByTestId("export-more"));
  const more = window.getByTestId("export-more-menu");
  await expect(more).toBeVisible();
  return more;
}

/** The fonts Chromium drew an element's text with, by name, and whether each is bundled with the app. */
export async function fontsDrawing(window: Page, selector: string) {
  const session = await window.context().newCDPSession(window);
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const { root } = await session.send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { fonts } = await session.send("CSS.getPlatformFontsForNode", { nodeId });
    return fonts
      .map((font) => ({
        family: font.familyName,
        name: font.postScriptName,
        bundled: font.isCustomFont,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } finally {
    await session.detach();
  }
}

/** What the local decision server says when it refuses a Document: the reason a row shows. */
export const DECISION_FAILURE = "The model stopped answering";

/**
 * A local decision server like Ollama's `/v1/systemone` (no model): a Folder chosen by what the
 * Document says (`folderFor`: Finance for an invoice, Reports otherwise), Invoice less sure
 * for an invoice, Report likely for a report, nothing else. `requests` counts what it was asked;
 * `delayMs` holds each answer back, for a test that does something else while Organize works;
 * `failFor` refuses those Documents, as a model that stops answering does.
 */
export async function decisionServer(
  folderFor: (text: string) => string = (text) =>
    text.includes("invoice") ? "Finance" : "Reports",
  { delayMs = 0, failFor }: { delayMs?: number; failFor?: (text: string) => boolean } = {},
): Promise<{ server: Server; readonly requests: number }> {
  let requests = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    response.setHeader("content-type", "application/json");
    if (request.url !== "/v1/systemone") {
      response.end(JSON.stringify({ models: [] }));
      return;
    }
    requests++;
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const text = JSON.stringify(body.state).toLowerCase();
    if (failFor?.(text)) {
      response.statusCode = 400;
      response.end(JSON.stringify({ detail: DECISION_FAILURE }));
      return;
    }
    const answers = Object.fromEntries(
      Object.entries(
        body.questions as Record<
          string,
          { type: string; instructions: string; criteria?: Record<string, string> }
        >,
      ).map(([id, question]) => {
        if (question.type === "choice") {
          const wanted = folderFor(text);
          const choice =
            Object.entries(question.criteria ?? {}).find(([, value]) =>
              value.startsWith(wanted),
            )?.[0] ?? "__unsorted__";
          return [id, { type: "choice", choice }];
        }
        const noul = question.instructions.includes("“Invoice”")
          ? text.includes("invoice")
            ? 0.65
            : 0.01
          : question.instructions.includes("“Report”")
            ? text.includes("report")
              ? 0.95
              : 0.01
            : 0.01;
        return [id, { type: "noul", noul }];
      }),
    );
    response.end(JSON.stringify({ answers }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    server,
    get requests() {
      return requests;
    },
  };
}

/**
 * What the one way in says on this machine: macOS takes files and a folder in
 * one sheet; Windows and Linux offer files, so the words say files (#1942).
 */
export const addFilesLabel = (language: "en" | "zh-CN") =>
  language === "en" ? "Add Documents…" : "添加文档…";

/** Its label's message key, for the menus and ⌘K that show it. */
export const addFilesLabelKey = "sidebar.plus.addDocuments" as const;

/** Records keydown → next paint for each key typed, and Event Timing entries. */
export async function installKeyLatency(window: Page): Promise<void> {
  await window.evaluate(() => {
    const w = window as unknown as {
      __keys?: number[];
      __events?: { name: string; duration: number }[];
    };
    if (w.__keys) return;
    w.__keys = [];
    w.__events = [];
    document.addEventListener(
      "keydown",
      (event) => {
        const t0 = event.timeStamp;
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => w.__keys?.push(performance.now() - t0);
          channel.port2.postMessage(0);
        });
      },
      true,
    );
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          w.__events?.push({ name: entry.name, duration: entry.duration });
        }
      }).observe({
        type: "event",
        durationThreshold: 16,
        buffered: false,
      } as PerformanceObserverInit);
    } catch {
      // Event Timing isn't supported
    }
  });
}

/**
 * The keys timed since the last take, and clears them. With `keys`, waits until that many have
 * been timed: each is timed once its frame is drawn, after the key itself.
 */
export async function takeKeyLatency(window: Page, { keys: typed }: { keys?: number } = {}) {
  if (typed !== undefined)
    await expect
      .poll(() => window.evaluate(() => (window as unknown as { __keys: number[] }).__keys.length))
      .toBeGreaterThanOrEqual(typed);
  return window.evaluate(() => {
    const w = window as unknown as {
      __keys: number[];
      __events: { name: string; duration: number }[];
    };
    const keys = [...w.__keys].sort((a, b) => a - b);
    const events = w.__events.filter((e) => /key|input/.test(e.name));
    w.__keys = [];
    w.__events = [];
    const q = (p: number) => keys[Math.min(keys.length - 1, Math.floor(p * keys.length))] ?? 0;
    const round = (v: number) => Math.round(v * 10) / 10;
    return {
      keys: keys.length,
      median: round(q(0.5)),
      p95: round(q(0.95)),
      max: round(keys.at(-1) ?? 0),
      over50: keys.filter((k) => k > 50).length,
      eventTimingOver16: events.length,
      eventTimingMax: round(Math.max(0, ...events.map((e) => e.duration))),
      // Event Timing (to the presented frame) for keydown only; keys it didn't report took < 16ms.
      presented: (() => {
        const downs = events.filter((e) => e.name === "keydown").map((e) => e.duration);
        const all = [
          ...downs,
          ...Array.from({ length: Math.max(0, keys.length - downs.length) }, () => 8),
        ].sort((a, b) => a - b);
        const at = (p: number) => all[Math.min(all.length - 1, Math.floor(p * all.length))] ?? 0;
        return {
          keydownsOver16: downs.length,
          median: at(0.5),
          p95: at(0.95),
          max: Math.max(0, ...downs),
        };
      })(),
    };
  });
}

/**
 * How long the Mind takes to open in place until `count` elements match `selector` in its own
 * pane, never the one it replaces, and a frame after.
 */
export async function msToOpen(window: Page, mindId: string, done: string, count: number) {
  return window.evaluate(
    async ({ id, selector, wanted }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const inPane = `article[data-mind-id="${CSS.escape(id)}"] ${selector}`;
      const start = performance.now();
      await core.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: id },
        where: { in: "place" },
      });
      for (;;) {
        if (document.querySelectorAll(inPane).length >= wanted) break;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return Math.round(performance.now() - start);
    },
    { id: mindId, selector: done, wanted: count },
  );
}

/** The largest .docx of the committed Word corpus (eval/word). */
export function largestCorpusFile(): string {
  const root = join(__dirname, "../eval/word");
  let largest = { path: "", size: 0 };
  const visit = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const stat = statSync(path);
      if (stat.isDirectory()) visit(path);
      else if (name.endsWith(".docx") && stat.size > largest.size)
        largest = { path, size: stat.size };
    }
  };
  visit(root);
  return largest.path;
}

/** ⌘J over what is selected, saying what to change: in the selection menu's field, or in the composer where the menu can't open (all of the Mind). */
export async function askToChange(window: Page, instruction: string) {
  await window.keyboard.press("ControlOrMeta+j");
  await expect
    .poll(() => window.evaluate(() => document.activeElement?.getAttribute("data-testid")))
    .toMatch(/^(selection-edit-field|composer-input)$/);
  await window.keyboard.type(instruction);
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("edit-pending")).toHaveCount(0);
  await expect(window.getByTestId("selection-edit-working")).toHaveCount(0);
}

/**
 * The core's `channel` as a core that can't always answer would: while `failing`, every call
 * fails, and the next `failNext` calls fail; the next `hold` calls wait, before the core's handler or, with `after`, after it has
 * answered; and `settle` ends the oldest one held (`resolveAll`, all of them). Resolves to how
 * many calls are held.
 */
export function controlReads(
  app: ElectronApplication,
  channel: string,
  change: {
    failing?: boolean;
    failNext?: number;
    hold?: number;
    after?: boolean;
    settle?: "reject" | "resolve" | "resolveAll";
  },
): Promise<number> {
  return app.evaluate(
    ({ ipcMain }, { name, what }) => {
      interface Control {
        failing: boolean;
        failNext: number;
        hold: number;
        after: boolean;
        held: ((how: "reject" | "resolve") => void)[];
      }
      const store = globalThis as unknown as { readControls?: Record<string, Control> };
      const controls = store.readControls ?? {};
      store.readControls = controls;
      let control = controls[name];
      if (!control) {
        const own: Control = { failing: false, failNext: 0, hold: 0, after: false, held: [] };
        control = own;
        controls[name] = own;
        const handlers = (
          ipcMain as unknown as {
            _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
          }
        )._invokeHandlers;
        const original = handlers.get(name);
        if (!original) throw new Error(`The ${name} handler is unavailable.`);
        ipcMain.removeHandler(name);
        ipcMain.handle(name, (event, ...args) => {
          if (own.hold > 0) {
            own.hold -= 1;
            const answered = own.after ? Promise.resolve(original(event, ...args)) : null;
            return new Promise((resolve, reject) => {
              own.held.push((how) =>
                how === "reject"
                  ? reject(new Error(`${name} is temporarily unavailable.`))
                  : resolve(answered ?? original(event, ...args)),
              );
            });
          }
          if (own.failing || own.failNext > 0) {
            own.failNext = Math.max(0, own.failNext - 1);
            throw new Error(`${name} is temporarily unavailable.`);
          }
          return original(event, ...args);
        });
      }
      if (what.failing !== undefined) control.failing = what.failing;
      if (what.failNext !== undefined) control.failNext = what.failNext;
      if (what.hold !== undefined) control.hold = what.hold;
      if (what.after !== undefined) control.after = what.after;
      if (what.settle === "resolveAll") {
        for (const end of control.held.splice(0)) end("resolve");
      } else if (what.settle) control.held.shift()?.(what.settle);
      return control.held.length;
    },
    { name: channel, what: change },
  );
}

/**
 * A window picture for the pull request's before and after, where `INCARNAMIND_SCREENSHOTS`
 * names a folder, or with the test's results where they are kept (Run named specs): motion
 * settled first, so nothing is caught moving.
 */
export async function capture(window: Page, name: string): Promise<void> {
  const kept = KEEP_ARTIFACTS ? test.info().outputPath("shots") : undefined;
  const folder = process.env.INCARNAMIND_SCREENSHOTS ?? kept;
  if (!folder) return;
  await motionSettled(window);
  await window.screenshot({ path: join(folder, `${name}.png`) });
}

/**
 * Films what `run` does in the window, where `INCARNAMIND_RECORDING` names a folder: one JPEG a
 * frame with when each was taken, for the pull request's flow beside the prototype.
 */
export async function film<T>(window: Page, run: () => Promise<T>): Promise<T> {
  const folder = process.env.INCARNAMIND_RECORDING;
  if (!folder) return run();
  await mkdir(folder, { recursive: true });
  const session = await window.context().newCDPSession(window);
  const writes: Promise<void>[] = [];
  const stamps: string[] = [];
  let frame = 0;
  session.on("Page.screencastFrame", (event) => {
    const name = `frame-${String(frame++).padStart(5, "0")}.jpg`;
    stamps.push(`${name} ${Date.now()}`);
    writes.push(writeFile(join(folder, name), Buffer.from(event.data, "base64")));
    void session.send("Page.screencastFrameAck", { sessionId: event.sessionId });
  });
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 85,
    maxWidth: 1440,
    maxHeight: 900,
    everyNthFrame: 2,
  });
  try {
    return await run();
  } finally {
    await session.send("Page.stopScreencast");
    await Promise.all(writes);
    await writeFile(join(folder, "frames.txt"), stamps.join("\n"));
    await session.detach();
  }
}

/** A second window of the app on the same data, as comparisons.spec.ts opens one. */
export async function secondWindow(app: ElectronApplication): Promise<Page> {
  const info = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const [first] = BrowserWindow.getAllWindows();
    if (!first) throw new Error("The app has no window.");
    return {
      url: first.webContents.getURL(),
      preload: `${electronApp.getAppPath()}/out/preload/index.js`,
    };
  });
  const spawned = app.waitForEvent("window");
  await app.evaluate(({ BrowserWindow }, values) => {
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      show: true,
      webPreferences: {
        preload: values.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    void win.loadURL(values.url);
  }, info);
  const second = await spawned;
  await second.waitForLoadState("domcontentloaded");
  await second.getByTestId("plus-menu").waitFor();
  return second;
}
