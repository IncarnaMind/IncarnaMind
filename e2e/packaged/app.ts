import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type ElectronApplication, _electron as electron } from "@playwright/test";
import { homeEnv } from "../../tests/helpers/home";
import { guardClipboard } from "../clipboardGuard";
import { skipFirstRunSetup } from "../firstRunSetup";
import { launchEnvironment } from "../launchEnvironment";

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
