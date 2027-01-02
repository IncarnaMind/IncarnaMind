import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ScheduleClock } from "../../src/main/updateSchedule";
import { CHECK_EVERY_MS, CHECK_SPREAD_MS } from "../../src/main/updateSchedule";
import { fakeClock } from "../helpers/scheduleClock";

const fixture = vi.hoisted(() => ({
  checkForUpdates: vi.fn(),
  downloadUpdate: vi.fn(),
  quitAndInstall: vi.fn(),
  showMessageBox: vi.fn(),
  releaseSingleInstanceLock: vi.fn(),
  openBrowser: vi.fn(),
  signed: true,
  prepareNative: true,
  checked: Promise.withResolvers<void>(),
  wrapperDownload: Promise.resolve(),
  autoInstallAtCheck: true,
  quitListenersAtCheck: 0,
  checkVersion: "0.1.0-test",
  updateData: "",
  updateCheckSafe: true,
  dfOut: "",
  mountOut: "",
  dfError: null as Error | null,
  accessError: null as NodeJS.ErrnoException | null,
  sdkInstallerPath: () => null as string | null,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    accessSync: (...args: Parameters<typeof actual.accessSync>) => {
      if (fixture.accessError) throw fixture.accessError;
      return actual.accessSync(...args);
    },
  };
});

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      releaseSingleInstanceLock: fixture.releaseSingleInstanceLock,
      getPath: () => fixture.updateData,
    }),
    autoUpdater: new EventEmitter(),
    BrowserWindow: { getAllWindows: () => [] },
  };
});
vi.mock("../../src/main/platform", () => ({ systemBrowser: { open: fixture.openBrowser } }));
vi.mock("../../src/main/systemDialogs", () => ({ showMessageBox: fixture.showMessageBox }));
vi.mock("node:child_process", () => ({
  execFile: (file: string, ...rest: unknown[]) => {
    const callback = rest.at(-1);
    if (typeof callback === "function") {
      if (file === "/bin/df") {
        callback(fixture.dfError, fixture.dfOut, "");
        return;
      }
      if (file === "/sbin/mount") {
        callback(fixture.dfError, fixture.mountOut, "");
        return;
      }
      callback(
        null,
        "",
        fixture.signed ? "Authority=Developer ID Application: fixture" : "Signature=adhoc",
      );
    }
  },
}));

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal("process", { ...process, platform: "linux" });
  vi.stubEnv("APPIMAGE", "/tmp/IncarnaMind.AppImage");
  fixture.signed = true;
  fixture.prepareNative = true;
  fixture.checked = Promise.withResolvers<void>();
  fixture.wrapperDownload = Promise.resolve();
  const { app, autoUpdater: native } = await import("electron");
  fixture.updateData = mkdtempSync(join(tmpdir(), "incarnamind-updater-data-"));
  const { UpdaterAppFixture, UpdaterSdkFixture } = await import("../helpers/updaterSdk");
  const sdk = Object.assign(
    new UpdaterSdkFixture(
      new UpdaterAppFixture(join(fixture.updateData, "unit"), app),
      () => fixture.quitAndInstall(),
      "0.1.0-test",
    ),
    {
      checkForUpdates: fixture.checkForUpdates,
      downloadUpdate: fixture.downloadUpdate,
      quitAndInstall: fixture.quitAndInstall,
    },
  );
  vi.doMock("../../src/main/autoUpdater", () => ({
    autoUpdater: sdk,
    updateCheckSendsNoInstallId: fixture.updateCheckSafe,
  }));
  app.removeAllListeners();
  native.removeAllListeners();
  sdk.removeAllListeners();
  sdk.autoDownload = false;
  sdk.autoInstallOnAppQuit = true;
  fixture.checkVersion = "0.1.0-test";
  fixture.autoInstallAtCheck = true;
  fixture.quitListenersAtCheck = 0;
  fixture.updateCheckSafe = true;
  fixture.dfOut = "";
  fixture.mountOut = "";
  fixture.dfError = null;
  fixture.accessError = null;
  fixture.sdkInstallerPath = () => sdk.downloadedEvent.downloadedFile;
  fixture.checkForUpdates.mockImplementation(async () => {
    fixture.autoInstallAtCheck = sdk.autoInstallOnAppQuit;
    fixture.quitListenersAtCheck = app.listenerCount("quit");
    fixture.checked.resolve();
    return {
      isUpdateAvailable: true,
      updateInfo: { version: fixture.checkVersion },
      downloadPromise: null,
    };
  });
  fixture.downloadUpdate.mockImplementation(() =>
    fixture.wrapperDownload.then(async () => {
      await sdk.completeFixtureDownload();
      if (fixture.prepareNative) queueMicrotask(() => native.emit("update-downloaded"));
      return [];
    }),
  );
});
afterEach(async () => {
  const { app, autoUpdater: native } = await import("electron");
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  app.removeAllListeners();
  native.removeAllListeners();
  sdk.removeAllListeners();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(fixture.updateData, { recursive: true, force: true });
});

async function start(
  options: {
    response?: number;
    settles?: boolean | Promise<boolean>;
    /** Read at each look, so a test can switch automatic checks off part way. */
    privacy?: boolean | (() => boolean);
    install?: () => void;
    prepare?: (version: string, reopens: boolean) => void;
    settings?: Promise<{ language: "en" | "zh-CN" }>;
    clock?: ScheduleClock;
  } = {},
) {
  const asked = Promise.withResolvers<void>();
  const installed = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  const failure = Promise.withResolvers<void>();
  const order: string[] = [];
  let updates: { restart(version: string): Promise<void> } | null = null;
  // The card shows as the dialog did; `response` 0 presses its Restart at once.
  const offer = vi.fn((shown: { kind: "ready" | "download"; version: string } | null) => {
    if (!shown) return;
    order.push(shown.kind);
    asked.resolve();
    if (shown.kind === "ready" && options.response === 0) void updates?.restart(shown.version);
  });
  fixture.quitAndInstall.mockImplementation(() => {
    order.push("install");
    options.install?.();
    installed.resolve();
  });
  const updater = await import("../../src/main/updater");
  const core = {
    getSettings: vi.fn(async () => options.settings ?? { language: "en" as const }),
    getPrivacySettings: vi.fn(async () => ({
      automaticUpdateChecks:
        typeof options.privacy === "function" ? options.privacy() : (options.privacy ?? true),
    })),
  };
  const settleQuit = vi.fn(async () => {
    order.push("settle");
    settled.resolve();
    return await (options.settles ?? true);
  });
  const failed = vi.fn((_error: unknown, _language: string, _reopens: boolean) =>
    failure.resolve(),
  );
  const started = vi.fn((reopens: boolean) => order.push(`started:${reopens}`));
  const prepared = vi.fn((version: string, reopens: boolean) => {
    order.push(`prepare:${reopens}`);
    options.prepare?.(version, reopens);
  });
  updates = updater.startAutoUpdates(
    core,
    settleQuit,
    failed,
    started,
    prepared,
    offer,
    options.clock && { clock: options.clock },
  );
  return {
    offer,
    updates,
    updater,
    core,
    settleQuit,
    failed,
    started,
    prepared,
    order,
    asked: asked.promise,
    installed: installed.promise,
    settled: settled.promise,
    failure: failure.promise,
  };
}

async function downloaded(response: number, settles = true) {
  const run = await start({ response, settles });
  await run.asked;
  return run;
}

const checkpoint = () => new Promise<void>((resume) => setImmediate(resume));

async function quitWithLateSdkListener() {
  const { app } = await import("electron");
  app.emit("quit", {}, 0);
}

test("a new start during an ordinary quit reopens without claiming the downloaded install was cancelled", async () => {
  const { updater } = await downloaded(1);
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  expect(updater.canReopenAfterUpdate()).toBe(true);
  expect(sdk.autoInstallOnAppQuit).toBe(true);
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
});

test("a native install owns reopening after quitting is settled", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  const { updater, failed, started, installed } = await downloaded(0);
  await installed;
  const { autoUpdater: native } = await import("electron");
  native.emit("before-quit-for-update");
  expect(started).toHaveBeenCalledExactlyOnceWith(true);
  expect(updater.canReopenAfterUpdate()).toBe(false);
  expect(failed).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).toHaveBeenCalledOnce();
});

test("a committed Restart awaiting the native install cannot reopen the old core", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  const { app } = await import("electron");
  const run = await start({
    response: 0,
    install: () => {
      app.emit("quit");
    },
  });
  await run.installed;
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", true);
  expect(run.started).not.toHaveBeenCalled();
  expect(run.updater.canReopenAfterUpdate()).toBe(false);
  expect(sdk.autoInstallOnAppQuit).toBe(true);
});

test("an automatic install on ordinary quit says that its installer will not reopen the app", async () => {
  const { updater, started } = await downloaded(1);
  const { app } = await import("electron");
  app.emit("quit");
  expect(started).toHaveBeenCalledExactlyOnceWith(false);
  expect(updater.canReopenAfterUpdate()).toBe(false);
});

test("keeping the app open during an update restart still allows a later new start", async () => {
  const run = await downloaded(0, false);
  await run.settled;
  await checkpoint();
  expect(run.updater.canReopenAfterUpdate()).toBe(true);
  expect(run.prepared).not.toHaveBeenCalled();
  expect(run.failed).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
});

test.each(["throws", "emits", "emits then throws"] as const)(
  "an installer that %s an error delegates to the single failure/exit path",
  async (how) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
    const run = await start({
      response: 0,
      install: () => {
        const error = new Error("Installer failed");
        if (how === "throws") throw error;
        sdk.emit("error", error);
        if (how === "emits then throws") throw error;
      },
    });
    await run.failure;
    expect(run.failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "Installer failed" }),
      "en",
      true,
    );
    expect(sdk.autoInstallOnAppQuit).toBe(true);
    expect(run.updater.canReopenAfterUpdate()).toBe(false);
  },
);

test("pending native preparation offers no Restart, leaves quitting uncommitted and permits a requested reopen", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  fixture.prepareNative = false;
  const download = Promise.withResolvers<void>();
  fixture.wrapperDownload = download.promise;
  const run = await start({ response: 0 });
  await fixture.checked.promise;
  download.resolve();
  await download.promise;
  await checkpoint();
  expect(run.offer).not.toHaveBeenCalled();
  expect(run.core.getSettings).toHaveBeenCalledOnce();
  expect(run.settleQuit).not.toHaveBeenCalled();
  expect(run.started).not.toHaveBeenCalled();
  expect(run.prepared).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
  expect(run.updater.canReopenAfterUpdate()).toBe(true);
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  expect(sdk.autoInstallOnAppQuit).toBe(true);
});

test("native preparation releases Ready before settling quitting and invoking the installer", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  fixture.prepareNative = false;
  const run = await start({ response: 0 });
  await fixture.checked.promise;
  await checkpoint();
  expect(run.order).toEqual([]);
  const { autoUpdater: native } = await import("electron");
  expect(native.listenerCount("update-downloaded")).toBe(1);
  expect(native.listenerCount("error")).toBe(1);
  native.emit("update-downloaded");
  await run.installed;
  expect(run.order).toEqual(["ready", "settle", "prepare:true", "install"]);
  expect(run.offer).toHaveBeenCalledExactlyOnceWith({ kind: "ready", version: "0.1.0-test" });
  expect(fixture.showMessageBox).not.toHaveBeenCalled();
  expect(run.settleQuit).toHaveBeenCalledOnce();
  expect(native.listenerCount("update-downloaded")).toBe(0);
  expect(native.listenerCount("error")).toBe(0);
  expect(run.started).not.toHaveBeenCalled();
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", true);
  native.emit("before-quit-for-update");
  expect(run.started).toHaveBeenCalledExactlyOnceWith(true);
  expect(run.updater.canReopenAfterUpdate()).toBe(false);
});

test("a native preparation error is reported in the background and leaves the original core callable", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  fixture.prepareNative = false;
  const background = Promise.withResolvers<void>();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => background.resolve());
  const run = await start({ response: 0 });
  await fixture.checked.promise;
  const { autoUpdater: native } = await import("electron");
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  const error = new Error("Native preparation failed");
  native.emit("error", error);
  await background.promise;
  expect(warn).toHaveBeenCalledExactlyOnceWith("The update check failed:", error);
  expect(sdk.autoInstallOnAppQuit).toBe(true);
  expect(run.offer).not.toHaveBeenCalled();
  expect(run.settleQuit).not.toHaveBeenCalled();
  expect(run.failed).not.toHaveBeenCalled();
  expect(run.started).not.toHaveBeenCalled();
  expect(run.prepared).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
  expect(native.listenerCount("update-downloaded")).toBe(0);
  expect(native.listenerCount("error")).toBe(0);
  expect(await run.core.getSettings()).toEqual({ language: "en" });
  expect(run.updater.canReopenAfterUpdate()).toBe(true);
  expect(run.updater.updateInstallsAtQuit()).toBe(false);
});

test("an unsigned Mac offers its download without waiting for native preparation", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  fixture.signed = false;
  fixture.prepareNative = false;
  const run = await downloaded(1);
  const { autoUpdater: native } = await import("electron");
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  expect(run.offer).toHaveBeenCalledExactlyOnceWith({ kind: "download", version: "0.1.0-test" });
  expect(fixture.showMessageBox).not.toHaveBeenCalled();
  expect(fixture.downloadUpdate).not.toHaveBeenCalled();
  expect(sdk.autoDownload).toBe(false);
  expect(sdk.autoInstallOnAppQuit).toBe(true);
  expect(native.listenerCount("update-downloaded")).toBe(0);
  expect(native.listenerCount("error")).toBe(0);
  expect(run.settleQuit).not.toHaveBeenCalled();
  expect(run.prepared).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
});

test("turning automatic checks off never waits for native preparation or starts the SDK check", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  fixture.prepareNative = false;
  const run = await start({ response: 0, privacy: false });
  await checkpoint();
  const { autoUpdater: native } = await import("electron");
  expect(fixture.checkForUpdates).not.toHaveBeenCalled();
  expect(native.listenerCount("update-downloaded")).toBe(0);
  expect(native.listenerCount("error")).toBe(0);
  expect(run.offer).not.toHaveBeenCalled();
  expect(run.settleQuit).not.toHaveBeenCalled();
  expect(run.prepared).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
});

test("Restart prepares the target before publishing installing or invoking the SDK, once across app quit", async () => {
  const { app } = await import("electron");
  const run = await start({
    response: 0,
    install: () => {
      app.emit("quit");
    },
  });
  await run.installed;
  expect(run.order).toEqual(["ready", "settle", "prepare:true", "started:true", "install"]);
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", true);
  expect(fixture.quitAndInstall).toHaveBeenCalledOnce();
});

test.each(["Restart", "ordinary quit"] as const)(
  "failed persistence before %s delegates once without changing the SDK install flag",
  async (how) => {
    const error = new Error("The install handoff could not be saved");
    const run = await start({
      response: how === "Restart" ? 0 : 1,
      prepare: () => {
        throw error;
      },
    });
    if (how === "ordinary quit") {
      await run.asked;
      await quitWithLateSdkListener();
    }
    await run.failure;
    const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
    expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", how === "Restart");
    expect(run.failed).toHaveBeenCalledExactlyOnceWith(error, "en", how === "Restart");
    expect(sdk.autoInstallOnAppQuit).toBe(true);
    expect(fixture.quitAndInstall).toHaveBeenCalledTimes(how === "Restart" ? 0 : 1);
    expect(run.updater.canReopenAfterUpdate()).toBe(false);
  },
);

test("ordinary quit prepares the target as not reopening before the late SDK quit listener installs", async () => {
  const run = await downloaded(1);
  expect(fixture.autoInstallAtCheck).toBe(true);
  expect(fixture.quitListenersAtCheck).toBeGreaterThan(0);
  await quitWithLateSdkListener();
  await run.installed;
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", false);
  expect(run.started).toHaveBeenCalledExactlyOnceWith(false);
  expect(run.order).toEqual(["ready", "prepare:false", "started:false", "install"]);
});

test("an automatic installer error keeps the requested quit and cached language", async () => {
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  const error = new Error("Automatic install failed");
  const run = await start({
    response: 1,
    install: () => {
      sdk.emit("error", error);
    },
  });
  await run.asked;
  await quitWithLateSdkListener();
  await run.failure;
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", false);
  expect(run.failed).toHaveBeenCalledExactlyOnceWith(error, "en", false);
  expect(run.started).toHaveBeenCalledExactlyOnceWith(false);
  expect(sdk.autoInstallOnAppQuit).toBe(true);
  expect(fixture.quitAndInstall).toHaveBeenCalledOnce();
});

for (const language of ["en", "zh-CN"] as const) {
  test.each(["installer", "persistence"] as const)(
    `a quit-time %s failure preserves a requested reopen and its cached language (${language})`,
    async (source) => {
      const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
      const error = new Error("The prepared update failed");
      const run = await start({
        response: 1,
        settings: Promise.resolve({ language }),
        install: () => {
          if (source === "installer") sdk.emit("error", error);
        },
        prepare: () => {
          if (source === "persistence") throw error;
        },
      });
      await run.asked;
      expect(run.updater.canReopenAfterUpdate()).toBe(true);
      await quitWithLateSdkListener();
      await run.failure;
      expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", true);
      expect(run.started).toHaveBeenCalledExactlyOnceWith(true);
      expect(run.failed).toHaveBeenCalledExactlyOnceWith(error, language, true);
      expect(sdk.autoInstallOnAppQuit).toBe(true);
    },
  );
}

test("language is cached before the SDK starts and its standard automatic install remains enabled", async () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  const settings = Promise.withResolvers<{ language: "en" }>();
  const run = await start({ response: 1, settings: settings.promise });
  await checkpoint();
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  expect(run.core.getSettings).toHaveBeenCalledOnce();
  expect(fixture.checkForUpdates).not.toHaveBeenCalled();
  expect(sdk.autoInstallOnAppQuit).toBe(true);
  expect(run.prepared).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
  settings.resolve({ language: "en" });
  await run.asked;
  expect(sdk.autoInstallOnAppQuit).toBe(true);
  expect(run.settleQuit).not.toHaveBeenCalled();
});

test("a packaged start deletes the update check's old install ID", async () => {
  const file = join(fixture.updateData, ".updaterId");
  writeFileSync(file, "old-install-id");
  await start();
  expect(existsSync(file)).toBe(false);
});

test("the update check stays off when the updater cannot strip its install ID", async () => {
  fixture.updateCheckSafe = false;
  const run = await start();
  await checkpoint();
  expect(fixture.checkForUpdates).not.toHaveBeenCalled();
  expect(run.started).not.toHaveBeenCalled();
  expect(run.offer).not.toHaveBeenCalled();
});

test("Restart persists and displays the completed download’s target, not earlier check metadata", async () => {
  fixture.checkVersion = "0.9.0-check";
  const run = await downloaded(0);
  await run.installed;
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", true);
  expect(run.offer).toHaveBeenCalledWith({ kind: "ready", version: "0.1.0-test" });
});

test("a later check finding the version already downloaded downloads nothing again", async () => {
  const time = fakeClock();
  const run = await start({ response: 1, clock: time.clock });
  await run.asked;
  await checkpoint();
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  expect(fixture.checkForUpdates).toHaveBeenCalledTimes(3);
  expect(fixture.downloadUpdate).toHaveBeenCalledOnce();
  expect(run.offer).toHaveBeenCalledExactlyOnceWith({ kind: "ready", version: "0.1.0-test" });
});

test("a newer version found while one waits replaces it, and Restart installs the newer", async () => {
  const time = fakeClock();
  const run = await start({ response: 1, clock: time.clock });
  await run.asked;
  await checkpoint();
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  fixture.checkVersion = "0.2.0-test";
  fixture.downloadUpdate.mockImplementation(async () => {
    sdk.emit("update-downloaded", {
      version: "0.2.0-test",
      releaseDate: "2026-12-17T00:00:00.000Z",
      files: [],
      path: "fixture.exe",
      sha512: "",
      downloadedFile: "fixture.exe",
    });
    return [];
  });
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  expect(run.offer.mock.calls).toEqual([
    [{ kind: "ready", version: "0.1.0-test" }],
    [null],
    [{ kind: "ready", version: "0.2.0-test" }],
  ]);
  await run.updates?.restart("0.2.0-test");
  await run.installed;
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.2.0-test", true);
});

test("switching automatic checks off while the settings and the updater load sends no request", async () => {
  const settings = Promise.withResolvers<{ language: "en" | "zh-CN" }>();
  let on = true;
  const run = await start({ privacy: () => on, settings: settings.promise });
  await checkpoint();
  on = false;
  settings.resolve({ language: "en" });
  await checkpoint();
  await checkpoint();
  expect(fixture.checkForUpdates).not.toHaveBeenCalled();
  expect(run.offer).not.toHaveBeenCalled();
});

test("switching automatic checks off while the first request is out downloads nothing", async () => {
  const answer = Promise.withResolvers<void>();
  const asked = fixture.checkForUpdates.getMockImplementation();
  fixture.checkForUpdates.mockImplementation(async () => {
    await answer.promise;
    return asked?.();
  });
  let on = true;
  const run = await start({ privacy: () => on });
  await vi.waitFor(() => expect(fixture.checkForUpdates).toHaveBeenCalledOnce());
  on = false;
  answer.resolve();
  await checkpoint();
  await checkpoint();
  expect(fixture.downloadUpdate).not.toHaveBeenCalled();
  expect(run.offer).not.toHaveBeenCalled();
});

test("two presses of Restart before the User answers quit once", async () => {
  const answer = Promise.withResolvers<boolean>();
  const run = await start({ response: 1, settles: answer.promise });
  await run.asked;
  const first = run.updates?.restart("0.1.0-test");
  const second = run.updates?.restart("0.1.0-test");
  answer.resolve(true);
  await Promise.all([first, second]);
  expect(run.settleQuit).toHaveBeenCalledOnce();
  expect(fixture.quitAndInstall).toHaveBeenCalledOnce();
});

test("Restart works again after the User keeps the app open", async () => {
  let answer = false;
  const run = await start({ response: 1, settles: Promise.resolve().then(() => answer) });
  await run.asked;
  await run.updates?.restart("0.1.0-test");
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
  answer = true;
  run.settleQuit.mockImplementation(async () => answer);
  await run.updates?.restart("0.1.0-test");
  expect(fixture.quitAndInstall).toHaveBeenCalledOnce();
});

test("a newer version found while Restart waits for the User's answer isn't downloaded, and the version on the card installs", async () => {
  const time = fakeClock();
  const answer = Promise.withResolvers<boolean>();
  const run = await start({ response: 1, settles: answer.promise, clock: time.clock });
  await run.asked;
  await checkpoint();
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  const found = Promise.withResolvers<void>();
  fixture.checkForUpdates.mockImplementation(async () => {
    await found.promise;
    return {
      isUpdateAvailable: true,
      updateInfo: { version: "0.2.0-test" },
      downloadPromise: null,
    };
  });
  fixture.downloadUpdate.mockImplementation(async () => {
    sdk.emit("update-downloaded", {
      version: "0.2.0-test",
      releaseDate: "2026-12-17T00:00:00.000Z",
      files: [],
      path: "fixture.exe",
      sha512: "",
      downloadedFile: "fixture.exe",
    });
    return [];
  });
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  const restarting = run.updates?.restart("0.1.0-test");
  await run.settled;
  // The check's answer comes back, and a download would finish, while the question is open.
  found.resolve();
  await checkpoint();
  await checkpoint();
  answer.resolve(true);
  await restarting;
  expect(fixture.downloadUpdate).toHaveBeenCalledOnce();
  expect(run.offer.mock.calls).toEqual([[{ kind: "ready", version: "0.1.0-test" }]]);
  expect(run.prepared).toHaveBeenCalledExactlyOnceWith("0.1.0-test", true);
  expect(fixture.quitAndInstall).toHaveBeenCalledOnce();
});

test("after the User keeps the app open, the checks go on as before", async () => {
  const time = fakeClock();
  const run = await start({ response: 1, settles: false, clock: time.clock });
  await run.asked;
  await checkpoint();
  await run.updates?.restart("0.1.0-test");
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  expect(fixture.checkForUpdates).toHaveBeenCalledTimes(2);
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
});

test("Restart pressed for a version that isn't the one ready restarts nothing", async () => {
  const run = await start({ response: 1 });
  await run.asked;
  await run.updates?.restart("0.0.9-test");
  expect(run.settleQuit).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
});

test("when a newer download fails while an older one waits, nothing installs on ordinary quit", async () => {
  const time = fakeClock();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const run = await start({ response: 1, clock: time.clock });
  await run.asked;
  await checkpoint();
  expect(run.updater.updateInstallsAtQuit()).toBe(true);
  fixture.checkVersion = "0.2.0-test";
  fixture.downloadUpdate.mockRejectedValueOnce(new Error("sha512 checksum mismatch"));
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  expect(run.offer.mock.calls).toEqual([[{ kind: "ready", version: "0.1.0-test" }], [null]]);
  expect(run.updater.updateInstallsAtQuit()).toBe(false);
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  await quitWithLateSdkListener();
  expect(sdk.autoInstallOnAppQuit).toBe(false);
  expect(run.prepared).not.toHaveBeenCalled();
  expect(fixture.quitAndInstall).not.toHaveBeenCalled();
});

test("a Linux AppImage in a read-only folder offers Download instead of Restart", async () => {
  fixture.accessError = Object.assign(new Error("permission denied"), { code: "EACCES" });
  vi.stubGlobal("process", { ...process, platform: "linux" });
  vi.stubEnv("APPIMAGE", "/opt/IncarnaMind/IncarnaMind.AppImage");
  const run = await downloaded(1);
  expect(run.offer).toHaveBeenCalledExactlyOnceWith({ kind: "download", version: "0.1.0-test" });
  expect(fixture.downloadUpdate).not.toHaveBeenCalled();
});

test("a macOS app under /AppTranslocation/ or on a read-only volume offers Download instead of Restart", async () => {
  vi.stubGlobal("process", {
    ...process,
    platform: "darwin",
    execPath:
      "/private/var/folders/xx/T/AppTranslocation/UUID/d/IncarnaMind.app/Contents/MacOS/IncarnaMind",
  });
  const translocated = await downloaded(1);
  expect(translocated.offer).toHaveBeenCalledExactlyOnceWith({
    kind: "download",
    version: "0.1.0-test",
  });
  expect(fixture.downloadUpdate).not.toHaveBeenCalled();
});

test("a signed macOS app on a read-only mounted DMG offers Download, while /Applications on writable Data volume offers Restart", async () => {
  vi.stubGlobal("process", {
    ...process,
    platform: "darwin",
    execPath: "/Volumes/IncarnaMind 0.1.0/IncarnaMind.app/Contents/MacOS/IncarnaMind",
  });
  fixture.dfOut =
    "Filesystem 512-blocks Used Available Capacity Mounted on\n/dev/disk6s1 100 100 0 100% /Volumes/IncarnaMind 0.1.0\n";
  fixture.mountOut =
    "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n/dev/disk6s1 on /Volumes/IncarnaMind 0.1.0 (hfs, local, nodev, nosuid, read-only)\n";
  const dmgRun = await downloaded(1);
  expect(dmgRun.offer).toHaveBeenCalledExactlyOnceWith({ kind: "download", version: "0.1.0-test" });
  expect(fixture.downloadUpdate).not.toHaveBeenCalled();

  vi.resetModules();
  vi.stubGlobal("process", {
    ...process,
    platform: "darwin",
    execPath: "/Applications/IncarnaMind.app/Contents/MacOS/IncarnaMind",
  });
  fixture.dfOut =
    "Filesystem 512-blocks Used Available Capacity Mounted on\n/dev/disk3s5 100 50 50 50% /System/Volumes/Data\n";
  fixture.mountOut =
    "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)\n";
  const appsRun = await downloaded(1);
  expect(appsRun.offer).toHaveBeenCalledExactlyOnceWith({ kind: "ready", version: "0.1.0-test" });

  vi.resetModules();
  fixture.dfError = new Error("df failed");
  const fallbackRun = await downloaded(1);
  expect(fallbackRun.offer).toHaveBeenCalledExactlyOnceWith({
    kind: "ready",
    version: "0.1.0-test",
  });
});

test("when a newer download fails while the older file is still intact on disk, the older offer is kept", async () => {
  const time = fakeClock();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const run = await start({ response: 1, clock: time.clock });
  await run.asked;
  await checkpoint();
  const existingPath = fixture.sdkInstallerPath();
  expect(existingPath).toBeTruthy();
  if (!existingPath) throw new Error("expected installerPath");
  mkdirSync(join(existingPath, ".."), { recursive: true });
  writeFileSync(existingPath, "valid-old-installer");
  fixture.checkVersion = "0.2.0-test";
  fixture.downloadUpdate.mockRejectedValueOnce(new Error("network failed before clearing cache"));
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  expect(run.offer.mock.calls).toEqual([
    [{ kind: "ready", version: "0.1.0-test" }],
    [null],
    [{ kind: "ready", version: "0.1.0-test" }],
  ]);
  expect(run.updater.updateInstallsAtQuit()).toBe(true);
});

test("on macOS with undefined installerPath, a newer download failing before handoff keeps the earlier ready update, but a native prep failure drops it", async () => {
  const time = fakeClock();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("process", {
    ...process,
    platform: "darwin",
    execPath: "/Applications/IncarnaMind.app/Contents/MacOS/IncarnaMind",
  });
  const { autoUpdater: sdk } = await import("../../src/main/autoUpdater");
  Object.defineProperty(sdk, "installerPath", { get: () => undefined, configurable: true });
  const run = await start({ response: 1, clock: time.clock });
  await run.asked;
  await checkpoint();

  // Failure during zip download (before update-downloaded) leaves Squirrel.Mac holding 0.1.0-test.
  fixture.checkVersion = "0.2.0-test";
  fixture.downloadUpdate.mockRejectedValueOnce(new Error("download failed before Squirrel"));
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  expect(run.offer.mock.calls).toEqual([
    [{ kind: "ready", version: "0.1.0-test" }],
    [null],
    [{ kind: "ready", version: "0.1.0-test" }],
  ]);
  expect(run.updater.updateInstallsAtQuit()).toBe(true);

  // Failure during native Squirrel.Mac preparation (after update-downloaded) does not restore 0.1.0-test.
  fixture.prepareNative = false;
  const { autoUpdater: native } = await import("electron");
  fixture.downloadUpdate.mockImplementationOnce(async () => {
    sdk.emit("update-downloaded", {
      version: "0.2.0-test",
      downloadedFile: "",
      files: [],
      path: "",
      sha512: "",
      releaseDate: "2027-01-01T00:00:00.000Z",
    });
    queueMicrotask(() => native.emit("error", new Error("Squirrel.Mac signature error")));
    return [];
  });
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  expect(run.offer.mock.calls).toEqual([
    [{ kind: "ready", version: "0.1.0-test" }],
    [null],
    [{ kind: "ready", version: "0.1.0-test" }],
    [null],
  ]);
  expect(run.updater.updateInstallsAtQuit()).toBe(false);
});
