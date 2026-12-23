import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { type ElectronApplication, _electron as electron, type Page } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { homeEnv } from "../../tests/helpers/home";
import { setWindowSize } from "../app";
import { guardClipboard } from "../clipboardGuard";
import { skipFirstRunSetup } from "../firstRunSetup";
import { launchEnvironment } from "../launchEnvironment";
import type { JourneyLanguage } from "./firstHourFixtures";

const root = resolve(__dirname, "../..");

/** Where `npm run dist:dir` puts the app's executable on this computer. */
function builtExecutable(): string {
  if (process.platform === "win32") return join(root, "dist", "win-unpacked", "IncarnaMind.exe");
  if (process.platform === "linux") return join(root, "dist", "linux-unpacked", "incarnamind");
  return join(root, "dist", "mac-arm64", "IncarnaMind.app/Contents/MacOS/IncarnaMind");
}

export const packagedExecutable = process.env.INCARNAMIND_PACKAGED_APP || builtExecutable();
const modelCache = process.env.INCARNAMIND_MODEL_CACHE;

/** `data` null: the app's own data folder, the one the system opens it on at login. */
export async function launchPackaged(
  home: string,
  data: string | null,
  {
    speech,
    testHooks,
    documents,
    skipFirstRun = true,
    extraArgs = [],
    extraEnv,
    env = {},
  }: {
    speech?: string;
    testHooks?: boolean;
    documents?: boolean;
    skipFirstRun?: boolean;
    extraArgs?: readonly string[];
    extraEnv?: Record<string, string | undefined>;
    /** More of the app's environment: a PATH with a stand-in command on it, say. */
    env?: Record<string, string>;
  } = {},
): Promise<ElectronApplication> {
  const temp = join(home, "Temp");
  await mkdir(temp, { recursive: true });
  if (documents) await mkdir(join(home, "Documents"), { recursive: true });
  const app = await electron.launch({
    executablePath: packagedExecutable,
    args: [
      "--use-mock-keychain",
      ...extraArgs,
      ...(speech
        ? [
            // Chromium's fake microphone plays this file; its audio service reads it only unsandboxed.
            "--no-sandbox",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            `--use-file-for-fake-audio-capture=${speech}`,
          ]
        : []),
    ],
    env: launchEnvironment({
      ...homeEnv(home),
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      INCARNAMIND_DATA_DIR: data ?? undefined,
      INCARNAMIND_TEST_HOOKS: testHooks ? "1" : undefined,
      ...env,
      ...extraEnv,
    }),
  });
  // A release build opens a fresh profile on the first run's setup: these specs start past it
  // unless a journey spec explicitly walks the first-run steps itself.
  if (skipFirstRun) await skipFirstRunSetup(await app.firstWindow());
  await guardClipboard(app);
  return app;
}

export async function copyModelsIn(dataDir: string): Promise<void> {
  if (modelCache !== undefined && existsSync(join(modelCache, "models"))) {
    await cp(join(modelCache, "models"), join(dataDir, "models"), { recursive: true });
  }
}

export async function copyModelsOut(dataDir: string): Promise<void> {
  if (modelCache !== undefined && existsSync(join(dataDir, "models"))) {
    await cp(join(dataDir, "models"), join(modelCache, "models"), { recursive: true });
  }
}

export async function packagedLogLines(dataDir: string, match: RegExp): Promise<string[]> {
  const logs = join(dataDir, "logs");
  const files = existsSync(logs) ? await readdir(logs) : [];
  return (await Promise.all(files.map((file) => readFile(join(logs, file), "utf8"))))
    .flatMap((text) => text.split("\n"))
    .filter((line) => match.test(line));
}

/**
 * Where ONNX Runtime keeps its device id and its queue of usage events under the app's home folder
 * (#2145): Application Support on macOS, and the cache folder on Linux, which the app's XDG_CACHE_HOME
 * puts at ~/.cache. It makes the folder when it starts, so a home without it never ran with
 * telemetry on. The Windows library keeps none.
 */
export const runtimeTelemetryFolders = (home: string): string[] => {
  const folder = join("Microsoft", "DeveloperTools", ".onnxruntime");
  if (process.platform === "darwin") return [join(home, "Library", "Application Support", folder)];
  if (process.platform === "linux") return [join(home, ".cache", folder)];
  return [];
};

/** Puts `script` on the app's PATH as the User's own `claude`, with `env` set in the command itself:
 * the app hands the program an environment of its own. Returns the environment to open the app with. */
export async function installStandInClaude(
  home: string,
  bin: string,
  script: string,
  env: Record<string, string>,
): Promise<Record<string, string>> {
  const entries = Object.entries(env);
  if (process.platform === "win32") {
    const set = entries.map(([name, value]) => `@set "${name}=${value}"\r\n`).join("");
    await writeFile(join(bin, "claude.cmd"), `${set}@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    const set = entries.map(([name, value]) => `export ${name}="${value}"\n`).join("");
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh\n${set}exec "${process.execPath}" "${script}" "$@"\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
    // Ensure login-shell PATH resolution puts our stand-in first before any system install.
    const profileLine = `export PATH="${bin}:$PATH"\n`;
    await writeFile(join(home, ".zshrc"), profileLine);
    await writeFile(join(home, ".zprofile"), profileLine);
    await writeFile(join(home, ".profile"), profileLine);
  }
  await writeFile(join(home, ".claude.json"), "{}\n");
  await mkdir(join(home, ".claude"), { recursive: true });
  return { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, ...env };
}

export function launchArgsForLanguage(language: JourneyLanguage): string[] {
  if (process.platform === "darwin") {
    return ["-AppleLanguages", language === "zh-CN" ? "(zh-Hans)" : "(en)"];
  }
  return language === "zh-CN" ? ["--lang=zh-CN"] : ["--lang=en-US"];
}

export function localeEnvForLanguage(language: JourneyLanguage): Record<string, string> {
  if (language === "zh-CN") {
    return { LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8", LANGUAGE: "zh_CN" };
  }
  return { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", LANGUAGE: "en_US" };
}

export async function sizeWindow(
  app: ElectronApplication,
  window: Page,
  width: number,
  height: number,
): Promise<{ width: number; height: number }> {
  const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize);
  const targetWidth = Math.min(width, workArea.width);
  const targetHeight = Math.min(height, workArea.height);
  await setWindowSize(app, window, targetWidth, targetHeight);
  return { width: targetWidth, height: targetHeight };
}

export async function ensureLanguage(window: Page, language: JourneyLanguage): Promise<void> {
  const current = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.getSettings()).language;
  });
  if (current !== language) {
    await window.evaluate(async (chosen) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosen } });
    }, language);
  }
}
