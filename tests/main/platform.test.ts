import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import { basename, join, relative } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { type Logger, SecretStorageError } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";

const held = vi.hoisted(() => {
  let resolve: (available: boolean) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  let availability = new Promise<boolean>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const state = {
    dataDir: "",
    backend: "gnome_libsecret",
    asked: 0,
    encryptCalls: 0,
    plainTextAllowed: false,
    plainTextAllowedAtEncrypt: null as boolean | null,
    onBattery: false,
    opened: [] as string[],
    get availability() {
      return availability;
    },
    release(available: boolean) {
      resolve(available);
    },
    rejectWith(error: Error) {
      reject(error);
    },
    reset() {
      availability = new Promise<boolean>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      state.backend = "gnome_libsecret";
      state.asked = 0;
      state.encryptCalls = 0;
      state.plainTextAllowed = false;
      state.plainTextAllowedAtEncrypt = null;
      state.onBattery = false;
    },
  };
  return state;
});

afterEach(() => vi.restoreAllMocks());

vi.mock("electron", () => {
  const deep = (): unknown =>
    new Proxy(() => undefined, {
      get: (_target, property) => (property === "then" ? undefined : deep()),
      apply: () => deep(),
    });
  const xor = (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0x5a));
  const safeStorage = {
    getSelectedStorageBackend: () => held.backend,
    setUsePlainTextEncryption: (use: boolean) => {
      if (use) held.plainTextAllowed = true;
    },
    isAsyncEncryptionAvailable: () => {
      held.asked += 1;
      return held.availability;
    },
    encryptStringAsync: async (plainText: string) => {
      held.encryptCalls += 1;
      held.plainTextAllowedAtEncrypt = held.plainTextAllowed;
      return xor(Buffer.from(plainText, "utf8"));
    },
    decryptStringAsync: async (cipherText: Buffer) => ({
      result: xor(cipherText).toString("utf8"),
      shouldReEncrypt: false,
    }),
  };
  const appTarget: Record<string, unknown> = {
    // As Electron on Windows for a temporary profile without its AppData folders (#3959).
    getPath: (name: string) => {
      if (name === "appData") throw new Error("Failed to get appData path");
      return held.dataDir;
    },
    getVersion: () => "0.0.0",
    getAppPath: () => held.dataDir,
    isPackaged: false,
    getPreferredSystemLanguages: () => ["en-US"],
    getLocaleCountryCode: () => "US",
  };
  const app = new Proxy(appTarget, {
    get: (target, property: string) => (property in target ? target[property] : deep()),
  });
  const powerMonitorTarget: Record<string, unknown> = {
    isOnBatteryPower: () => held.onBattery,
  };
  const powerMonitor = new Proxy(powerMonitorTarget, {
    get: (target, property: string) => (property in target ? target[property] : deep()),
  });
  const module: Record<string, unknown> = { app, powerMonitor, safeStorage };
  for (const name of [
    "autoUpdater",
    "BaseWindow",
    "BrowserWindow",
    "ipcMain",
    "Menu",
    "nativeTheme",
    "nativeUpdater",
    "net",
    "Notification",
    "protocol",
    "screen",
    "session",
    "shell",
    "utilityProcess",
    "WebContentsView",
    "dialog",
    "clipboard",
    "nativeImage",
    "systemPreferences",
    "desktopCapturer",
    "webContents",
  ]) {
    module[name] = deep();
  }
  module.shell = { openExternal: async (url: string) => void held.opened.push(url) };
  return { ...module, default: module };
});

vi.mock("../../src/main/agentShim?modulePath", () => ({ default: "agentShim.js" }));
vi.mock("../../src/main/embedder", () => ({ createUtilityProcessEmbedder: () => ({}) }));
vi.mock("../../src/main/reranker", () => ({ createUtilityProcessCrossEncoder: () => ({}) }));
vi.mock("../../src/main/transcriber", () => ({ createUtilityProcessTranscriber: () => ({}) }));
vi.mock("../../src/main/speakerSeparator", () => ({ createUtilityProcessSeparator: () => ({}) }));
vi.mock("../../src/main/scanReader", () => ({ createUtilityProcessTextRecognizer: () => ({}) }));

const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

test("the adapters wait for the system store's answer, and a refused save is worded", async () => {
  held.reset();
  held.dataDir = await createTempDataFolder();
  const { createElectronAdapters } = await import("../../src/main/platform");
  const logged = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  let resolved = false;
  const adaptersReady = Promise.resolve(
    createElectronAdapters(logged, { dataDirIsDefault: false }),
  ).then((adapters) => {
    resolved = true;
    return adapters;
  });
  await new Promise((resolve) => setImmediate(resolve));

  // Asked once, when the adapters are built, and not answered yet: the log says what it waits on.
  expect(held.asked).toBe(1);
  expect(resolved).toBe(false);
  expect(logged.info).toHaveBeenCalledWith("secrets.encryption.waiting");
  expect(logged.info).not.toHaveBeenCalledWith("secrets.encryption.ready", expect.anything());

  held.release(false);
  const adapters = await adaptersReady;
  expect(logged.info).toHaveBeenCalledWith("secrets.encryption.ready", {
    protection: "unavailable",
  });

  const core = startCore(await createTempDataFolder(), { keychain: adapters.keychain });
  expect(await core.getSecretStorage()).toEqual({
    protection: "unavailable",
    plainTextAccepted: false,
    canSave: false,
  });

  const saving = core.saveChatProvider({
    kind: "openai",
    apiKey: "sk-test-held-0123456789",
    modelId: "gpt-5.4-mini",
  });
  await expect(saving).rejects.toBeInstanceOf(SecretStorageError);
  await expect(saving).rejects.toThrow(
    "This system can’t encrypt API keys, so they can’t be saved.",
  );
  // The worded refusal came before the encryptor was asked.
  expect(held.encryptCalls).toBe(0);
  core.close();
});

test("an answer of yes makes the system store the protection", async () => {
  held.reset();
  held.dataDir = await createTempDataFolder();
  const { createElectronAdapters } = await import("../../src/main/platform");

  const adaptersReady = Promise.resolve(createElectronAdapters(log, { dataDirIsDefault: false }));
  held.release(true);
  const adapters = await adaptersReady;

  const core = startCore(await createTempDataFolder(), { keychain: adapters.keychain });
  expect(await core.getSecretStorage()).toEqual({
    protection: "os",
    plainTextAccepted: false,
    canSave: true,
  });
  core.close();
});

test("a rejected availability check fails closed and logs only the reason", async () => {
  held.reset();
  held.dataDir = await createTempDataFolder();
  const logged = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const { createElectronAdapters } = await import("../../src/main/platform");

  const adaptersReady = Promise.resolve(
    createElectronAdapters(logged, { dataDirIsDefault: false }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  expect(held.asked).toBe(1);
  held.rejectWith(new Error("The keyring is locked."));
  const adapters = await adaptersReady;

  expect(logged.warn).toHaveBeenCalledWith("secrets.encryption", {
    reason: "The keyring is locked.",
  });
  const core = startCore(await createTempDataFolder(), { keychain: adapters.keychain });
  expect(await core.getSecretStorage()).toEqual({
    protection: "unavailable",
    plainTextAccepted: false,
    canSave: false,
  });

  const saving = core.saveChatProvider({
    kind: "openai",
    apiKey: "sk-test-rejected-0123456789",
    modelId: "gpt-5.4-mini",
  });
  await expect(saving).rejects.toBeInstanceOf(SecretStorageError);
  expect(held.encryptCalls).toBe(0);
  core.close();
});

test("Linux without a keyring never asks, and plain text is on before the first encrypt", async () => {
  held.reset();
  held.backend = "basic_text";
  held.dataDir = await createTempDataFolder();
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  const { createElectronAdapters } = await import("../../src/main/platform");

  const adaptersReady = Promise.resolve(createElectronAdapters(log, { dataDirIsDefault: false }));
  // If the cipher wrongly asks, answering here makes the test fail at its first check instead of hanging to the timeout.
  held.release(true);
  const adapters = await adaptersReady;
  const core = startCore(await createTempDataFolder(), { keychain: adapters.keychain });

  expect(held.asked).toBe(0);
  expect(await core.getSecretStorage()).toEqual({
    protection: "plain-text",
    plainTextAccepted: false,
    canSave: false,
  });
  const refused = core.saveChatProvider({
    kind: "openai",
    apiKey: "sk-test-plain-0123456789",
    modelId: "gpt-5.4-mini",
  });
  await expect(refused).rejects.toBeInstanceOf(SecretStorageError);
  await expect(refused).rejects.toThrow(
    "No keyring running, so keys would be unencrypted. Start GNOME Keyring or KWallet.",
  );

  await core.acceptPlainTextSecretStorage();
  await core.saveChatProvider({
    kind: "openai",
    apiKey: "sk-test-plain-0123456789",
    modelId: "gpt-5.4-mini",
  });
  expect(held.plainTextAllowedAtEncrypt).toBe(true);
  expect(await core.listChatProviders()).toEqual([expect.objectContaining({ hasApiKey: true })]);
  core.close();
});

// protects=the app starts where Electron can't find the application-data folder (a temporary Windows profile without AppData, #3959), and the folder where its own AI works is still known, inside the home folder it was given and not made yet; fails_when=the start throws "Failed to get appData path", or the folder is outside the home or made at start
test("starts where Electron can't find the application-data folder", async () => {
  held.reset();
  held.dataDir = await createTempDataFolder();
  const { createElectronAdapters } = await import("../../src/main/platform");

  const adaptersReady = Promise.resolve(createElectronAdapters(log, { dataDirIsDefault: false }));
  held.release(true);
  const adapters = await adaptersReady;

  const [conversations] = adapters.paths.ownFolders ?? [];
  expect(basename(conversations ?? "")).toMatch(/^IncarnaMind Own AI conversations [0-9a-f]{12}$/);
  expect(relative(homedir(), conversations ?? "").startsWith("..")).toBe(false);
  expect(existsSync(conversations ?? "")).toBe(false);
});

test("adapters expose the machine's core count and live battery state", async () => {
  held.reset();
  held.dataDir = await createTempDataFolder();
  const { createElectronAdapters } = await import("../../src/main/platform");

  const adaptersReady = Promise.resolve(createElectronAdapters(log, { dataDirIsDefault: false }));
  held.release(true);
  const adapters = await adaptersReady;

  expect(adapters.cores).toBe(availableParallelism());
  expect(adapters.onBattery?.()).toBe(false);
  held.onBattery = true;
  expect(adapters.onBattery?.()).toBe(true);
});

test("startup schedules background removal of leftover runtimes/python-<hex> folders", async () => {
  held.reset();
  held.dataDir = await createTempDataFolder();
  const pythonDir = join(held.dataDir, "runtimes", "python-0123456789abcdef");
  await mkdir(pythonDir, { recursive: true });
  await writeFile(join(pythonDir, "ready.json"), "{}");
  const { createElectronAdapters } = await import("../../src/main/platform");

  const adaptersReady = Promise.resolve(createElectronAdapters(log, { dataDirIsDefault: false }));
  held.release(true);
  await adaptersReady;

  await vi.waitFor(() => {
    expect(existsSync(join(held.dataDir, "runtimes"))).toBe(false);
  });
});

test("a pressed link opens the browser, or the mail app with the address alone", async () => {
  held.opened.length = 0;
  const { openLink } = await import("../../src/main/openLink");
  await openLink("https://example.com/a?b=c");
  await openLink("mailto:ada@example.com?subject=Hi&body=Text&attach=/etc/hosts");
  await expect(openLink("mailto:?to=ada@example.com")).rejects.toThrow("Refusing to open");
  await expect(openLink("file:///etc/hosts")).rejects.toThrow("Refusing to open");
  expect(held.opened).toEqual(["https://example.com/a?b=c", "mailto:ada@example.com"]);
});
