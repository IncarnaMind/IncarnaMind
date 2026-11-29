import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve, sep } from "node:path";
import { chromium, type ElectronApplication, expect, type Page } from "@playwright/test";
import { isRecord } from "../src/core/errors";
import { APP_ARGS, homeEnv, KEYCHAIN_ARGS } from "../tests/helpers/home";
import { launchEnvironment, standIns } from "./launchEnvironment";
import { assertTestBuild } from "./testBuild";

export type { LifecycleApps } from "./lifecycleApps";
export { prepareLifecycleApps } from "./lifecycleApps";

type LifecycleEnvironment = Readonly<Record<string, string | undefined>>;
const ownedExecutables = new Set<string>();

export function mainExecutable(env: LifecycleEnvironment = process.env): string {
  const packaged = env.INCARNAMIND_PACKAGED_APP;
  if (packaged === undefined) return require("electron") as unknown as string;
  if (!packaged.trim()) throw new Error("The packaged executable path is empty.");
  return resolve(packaged);
}

function mainPreloads(args: string[]): { preloads: string[]; remaining: string[] } {
  const preloads: string[] = [];
  const remaining: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "-r" || arg === "--require") {
      const file = args[++index];
      if (!file) throw new Error("The lifecycle preload has no file path.");
      preloads.push(resolve(file));
    } else if (arg?.startsWith("--require=")) {
      preloads.push(resolve(arg.slice("--require=".length)));
    } else if (arg !== undefined) remaining.push(arg);
  }
  return { preloads, remaining };
}

export const mainArguments = (
  args: string[] = [],
  env: LifecycleEnvironment = process.env,
): string[] => [
  ...KEYCHAIN_ARGS,
  "--no-sandbox",
  ...(env.INCARNAMIND_PACKAGED_APP || env.INCARNAMIND_TEST_APP_DIR
    ? mainPreloads(args).remaining
    : args),
  ...(env.INCARNAMIND_PACKAGED_APP
    ? []
    : [env.INCARNAMIND_TEST_APP_DIR ?? resolve(__dirname, "..")]),
  ...APP_ARGS,
];

export const lifecycleHomeEnv = (home: string): Record<string, string> => ({
  ...homeEnv(home),
  APPDATA: join(home, "AppData", "Roaming"),
  LOCALAPPDATA: join(home, "AppData", "Local"),
});

export async function assertPackagedMain(app: ElectronApplication): Promise<void> {
  const executable = process.env.INCARNAMIND_PACKAGED_APP;
  if (!executable) return;
  const actual = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    executable: process.execPath,
    lifecycleMain: (globalThis as { incarnamindLifecycleMain?: { realMain: string } })
      .incarnamindLifecycleMain,
  }));
  const key = (path: string) =>
    process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  expect(actual.packaged).toBe(true);
  expect(key(actual.executable)).toBe(key(executable));
  expect(key(actual.appPath)).toBe(key(join(actual.resourcesPath, "app.asar")));
  expect(actual.lifecycleMain?.realMain).toBe(join(actual.appPath, "out", "main", "index.js"));
}

const stderrLogs = new WeakMap<ChildProcess, string>();

/** Starts a copy with its stderr in `stderrLogPath`, where `devToolsPort` reads its port. */
export function startLifecycleCopy(
  dataDir: string,
  home: string,
  args: string[],
  extraEnv: Record<string, string> = {},
  stderrLogPath = join(home, `copy-${randomUUID()}.stderr.log`),
): ChildProcess {
  const env = launchEnvironment({
    ...lifecycleHomeEnv(home),
    INCARNAMIND_PACKAGED_APP: process.env.INCARNAMIND_PACKAGED_APP,
    INCARNAMIND_PACKAGED_UPDATED_APP: process.env.INCARNAMIND_PACKAGED_UPDATED_APP,
    INCARNAMIND_DATA_DIR: dataDir,
    INCARNAMIND_TEST_HOOKS: "1",
    ...standIns(),
    INCARNAMIND_TEST_AUDIO: "fake",
    INCARNAMIND_TEST_CONNECTOR_REGISTRY: "http://127.0.0.1:9",
    ...extraEnv,
  });
  if (env.INCARNAMIND_PACKAGED_APP || env.INCARNAMIND_TEST_APP_DIR)
    env.INCARNAMIND_TEST_MAIN_PRELOADS = JSON.stringify(mainPreloads(args).preloads);
  if (!env.INCARNAMIND_PACKAGED_APP) assertTestBuild();
  const executable = mainExecutable(env);
  ownedExecutables.add(executable);
  if (env.INCARNAMIND_PACKAGED_UPDATED_APP)
    ownedExecutables.add(resolve(env.INCARNAMIND_PACKAGED_UPDATED_APP));
  const fd = openSync(stderrLogPath, "a");
  try {
    const copy = spawn(executable, mainArguments(args, env), {
      env,
      stdio: ["ignore", "ignore", fd],
      detached: true,
    });
    stderrLogs.set(copy, stderrLogPath);
    return copy;
  } finally {
    closeSync(fd);
  }
}

// A closed port can come back from the next listen on port 0 (Linux picks one at random), and two
// copies given one DevTools port are observed as one copy counted twice.
const handedOut = new Set<number>();

/**
 * A port found free and closed, for a copy whose port the test cannot read: one the app or a
 * fixture relaunches, since Electron's relauncher does not keep its stderr. Another process can
 * take the port before that copy binds it (#3594), so a copy the test starts itself uses
 * `--remote-debugging-port=0` and `devToolsPort`. Its callers are the update tests in
 * `updateLifecycle.spec.ts` and `singleInstance.spec.ts`, for `INCARNAMIND_TEST_UPDATE_NEXT_PORT`.
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await closedPort();
    if (handedOut.has(port)) continue;
    handedOut.add(port);
    return port;
  }
}

const closedPort = (): Promise<number> =>
  new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        fail(new Error("The lifecycle test has no listening port."));
        return;
      }
      server.close(() => done(address.port));
    });
  });

/** Zero when DevTools is unreachable; a stopped listener must not block observing other copies. */
export async function windowsOf(port: number): Promise<number> {
  const signal = AbortSignal.timeout(1_000);
  try {
    const targets: unknown = await (
      await fetch(`http://127.0.0.1:${port}/json/list`, { signal })
    ).json();
    if (!Array.isArray(targets)) throw new Error("The copy returned no DevTools targets.");
    return targets.filter(
      (each) =>
        isRecord(each) &&
        each.type === "page" &&
        typeof each.url === "string" &&
        each.url.startsWith("file://"),
    ).length;
  } catch (error) {
    if (signal.aborted) return 0;
    if (error instanceof TypeError && error.message === "fetch failed") return 0;
    throw error;
  }
}

async function stderrOf(copy: ChildProcess): Promise<string> {
  const path = stderrLogs.get(copy);
  if (path === undefined) throw new Error("The copy was not started by startLifecycleCopy.");
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    // The log goes with the test's home folder when the test cleans up.
    if (isRecord(error) && error.code === "ENOENT") return "";
    throw error;
  }
}

/** The DevTools port a copy started with `--remote-debugging-port=0` has printed, if any yet. */
export async function printedDevToolsPort(copy: ChildProcess): Promise<number | undefined> {
  const printed = (await stderrOf(copy)).match(/DevTools listening on ws:\/\/[^/\s]+:(\d+)\//);
  return printed ? Number(printed[1]) : undefined;
}

/**
 * The DevTools port of a copy started with `--remote-debugging-port=0`, once the copy prints it.
 * Chromium binds that port itself; a port found free beforehand can be taken first (#3594).
 * Fails with the copy's exit code and the end of its stderr if it ends without printing one.
 */
export async function devToolsPort(copy: ChildProcess, timeout = 60_000): Promise<number> {
  const deadline = performance.now() + timeout;
  for (;;) {
    const ended = copy.exitCode !== null || copy.signalCode !== null;
    const port = await printedDevToolsPort(copy);
    if (port !== undefined) return port;
    if (ended || performance.now() > deadline) {
      const tail = (await stderrOf(copy)).trimEnd().split("\n").slice(-20).join("\n");
      const what = ended
        ? `ended (exit code ${copy.exitCode}, signal ${copy.signalCode}) before printing its DevTools port`
        : `printed no DevTools port within ${timeout} ms`;
      throw new Error(`Copy ${copy.pid} ${what}. Its stderr ends:\n${tail}`);
    }
    await new Promise((done) => setTimeout(done, 50));
  }
}

/**
 * The windows of a copy started with `--remote-debugging-port=0`: none before it has a port, and
 * none once it has ended, when its port may be another copy's.
 */
export async function windowsOfCopy(copy: ChildProcess): Promise<number> {
  if (copy.exitCode !== null || copy.signalCode !== null) return 0;
  const port = await printedDevToolsPort(copy);
  return port === undefined ? 0 : windowsOf(port);
}

export async function inCopyWindow(
  port: number | undefined,
  use: (window: Page) => Promise<void>,
): Promise<void> {
  if (port === undefined) throw new Error("The copy has no DevTools port.");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  try {
    const window = browser.contexts()[0]?.pages()[0];
    if (!window) throw new Error("The copy has no window.");
    await window.getByTestId("plus-menu").waitFor();
    await use(window);
  } finally {
    await browser.close();
  }
}

export interface ListedCopy {
  pid: number;
  args: string;
}

const hasTag = (args: string, tag: string): boolean =>
  args.split(/\s+/).some((arg) => arg === tag || arg === `"${tag}"` || arg === `'${tag}'`);

const windowsInventory = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$tag = $env:INCARNAMIND_PROCESS_TAG
$folders = ConvertFrom-Json $env:INCARNAMIND_PROCESS_FOLDERS
$rows = @(Get-CimInstance Win32_Process | Where-Object {
  if (-not $_.ExecutablePath -or -not $_.CommandLine -or -not $_.CommandLine.Contains($tag)) { return $false }
  foreach ($folder in $folders) {
    if ($_.ExecutablePath.StartsWith($folder, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
} | ForEach-Object { @{ pid = [int]$_.ProcessId; args = [string]$_.CommandLine } })
ConvertTo-Json -InputObject $rows -Compress
`;

export function listedCopies(tag: string, executable?: string): ListedCopy[] {
  if (!tag || /\s/.test(tag))
    throw new Error("A lifecycle process tag must be one nonempty argument.");
  return listedProcesses(tag, (args) => hasTag(args, tag), executable);
}

/** The processes of the app's executables whose command line has `text` and `matches`. */
function listedProcesses(
  text: string,
  matches: (args: string) => boolean,
  executable?: string,
): ListedCopy[] {
  const executables = executable
    ? [executable]
    : [mainExecutable(), ...ownedExecutables, process.env.INCARNAMIND_PACKAGED_UPDATED_APP];
  const prefixes = [
    ...new Set(
      executables.flatMap((file) => {
        if (!file) return [];
        const directory = process.platform === "darwin" ? dirname(dirname(file)) : dirname(file);
        return [resolve(directory) + sep];
      }),
    ),
  ];
  if (process.platform === "win32") {
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", windowsInventory],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          INCARNAMIND_PROCESS_TAG: text,
          INCARNAMIND_PROCESS_FOLDERS: JSON.stringify(prefixes),
        },
      },
    );
    const rows: unknown = JSON.parse(output.replace(/^\uFEFF/, ""));
    if (!Array.isArray(rows))
      throw new Error("The Windows lifecycle process inventory is not a list.");
    return rows.flatMap((row) => {
      if (
        !isRecord(row) ||
        !Number.isSafeInteger(row.pid) ||
        typeof row.pid !== "number" ||
        row.pid <= 0 ||
        typeof row.args !== "string"
      )
        throw new Error("The Windows lifecycle process inventory has an invalid row.");
      return matches(row.args) ? [{ pid: row.pid, args: row.args }] : [];
    });
  }
  const uid = process.getuid?.();
  if (uid === undefined)
    throw new Error("The lifecycle process inventory cannot identify this user.");
  const output = execFileSync("ps", ["-A", "-ww", "-o", "uid=", "-o", "pid=", "-o", "args="], {
    encoding: "utf8",
  });
  return output.split("\n").flatMap((line) => {
    const [, owner, pid, args = ""] = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/) ?? [];
    return pid &&
      Number(owner) === uid &&
      prefixes.some((prefix) => args.startsWith(prefix)) &&
      matches(args)
      ? [{ pid: Number(pid), args }]
      : [];
  });
}

export const copiesWith = (tag: string, relaunching = false): number[] =>
  listedCopies(tag).flatMap(({ pid, args }) =>
    !args.includes("--type=") || (relaunching && args.includes("--type=relauncher")) ? [pid] : [],
  );

/**
 * The Chromium helpers still running on `dataDir`: the GPU process, the network service and the
 * renderers name it in `--user-data-dir`, and they end a moment after their copy's main process.
 * On Linux the network service then writes its cache index into the folder, so a folder removed
 * before they have ended comes back (#1741).
 */
export const helpersOn = (dataDir: string, executable?: string): ListedCopy[] =>
  listedProcesses(dataDir, (args) => namesDataFolder(args, dataDir), executable);

/**
 * Whether a command line, as the system lists it, gives `--user-data-dir` the value `dataDir`. The
 * list joins arguments with spaces, and on Windows a path with a space is printed quoted: the
 * whole argument when Node started the copy, the value alone when Chromium started a helper.
 */
export function namesDataFolder(args: string, dataDir: string): boolean {
  const printed = [
    `--user-data-dir=${dataDir}`,
    `"--user-data-dir=${dataDir}"`,
    `--user-data-dir="${dataDir}"`,
  ];
  return printed.some((text) => {
    for (let at = args.indexOf(text); at !== -1; at = args.indexOf(text, at + 1)) {
      const before = args[at - 1];
      const after = args[at + text.length];
      if ((before === undefined || /\s/.test(before)) && (after === undefined || /\s/.test(after)))
        return true;
    }
    return false;
  });
}

/**
 * Waits until no helper of a copy runs on `dataDir`. A helper still running would write the folder
 * back once it was removed, so this fails naming each one, and the caller keeps the folder.
 */
export async function waitForHelpersToEnd(
  dataDir: string,
  { timeout = 5_000, executable }: { timeout?: number; executable?: string } = {},
): Promise<void> {
  const deadline = performance.now() + timeout;
  for (;;) {
    const running = helpersOn(dataDir, executable);
    if (running.length === 0) return;
    if (performance.now() > deadline)
      throw new Error(
        `Helpers still run on the data folder after ${timeout} ms, so it is kept: ${dataDir}\n${running
          .map(({ pid, args }) => `${pid} ${args}`)
          .join("\n")}`,
      );
    await new Promise((done) => setTimeout(done, 100));
  }
}

export function killCopies(tag: string, executable?: string): number[] {
  for (const { pid } of listedCopies(tag, executable)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (!isRecord(error) || error.code !== "ESRCH") throw error;
    }
  }
  return listedCopies(tag, executable).map(({ pid }) => pid);
}
