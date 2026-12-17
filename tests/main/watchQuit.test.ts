import { afterEach, describe, expect, test, vi } from "vitest";

const stand = vi.hoisted(() => ({
  closing: null as Promise<void> | null,
  updateWaits: false,
  calls: [] as string[],
}));

vi.mock("electron", () => ({
  app: { exit: () => stand.calls.push("exit") },
  session: {
    defaultSession: {
      flushStorageData: () => stand.calls.push("flushStorageData"),
      cookies: { flushStore: async () => void stand.calls.push("flushStore") },
    },
  },
}));
vi.mock("../../src/core/documents/osWatch", () => ({
  stallWatchWorkerClose: () => undefined,
  watchWorkersClosing: () => stand.closing,
}));
vi.mock("../../src/main/updater", () => ({ updateInstallsAtQuit: () => stand.updateWaits }));

const { createWatchQuit, holdQuitForWatchWorker } = await import("../../src/main/watchQuit");

function gate() {
  let open: () => void = () => undefined;
  const shut = new Promise<void>((done) => {
    open = done;
  });
  return { shut, open };
}

const willQuit = () => {
  const event = { defaultPrevented: false, preventDefault: () => (event.defaultPrevented = true) };
  return event;
};

function host(closing: Promise<void> | null, flush: () => Promise<void> = async () => undefined) {
  const calls: string[] = [];
  const update = { waits: false };
  return {
    calls,
    update,
    host: {
      closing: () => closing,
      mayEnd: () => !update.waits,
      flush: async () => {
        calls.push("flush");
        await flush();
      },
      exit: () => calls.push("exit"),
      end: () => calls.push("end"),
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  stand.closing = null;
  stand.updateWaits = false;
  stand.calls = [];
});

describe("a quit waits a short while for the folder-watch worker (#4407)", () => {
  test("with no worker closing the quit isn't held", () => {
    const { host: h, calls } = host(null);
    const log = { warn: vi.fn() };
    const event = willQuit();
    expect(createWatchQuit(h, log).hold(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  test("a worker that exits within the limit lets the app exit the usual way, nothing logged", async () => {
    vi.useFakeTimers();
    const worker = gate();
    const { host: h, calls } = host(worker.shut);
    const log = { warn: vi.fn() };
    const quit = createWatchQuit(h, log, 2_000);
    const event = willQuit();
    expect(quit.hold(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    worker.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["exit"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toEqual(["exit"]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  test("a worker stuck in the OS: one line with the wait, Chromium's storage written, then the app ends", async () => {
    vi.useFakeTimers();
    const { host: h, calls } = host(new Promise<void>(() => undefined));
    const log = { warn: vi.fn() };
    const quit = createWatchQuit(h, log, 2_000);
    quit.hold(willQuit());
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    const [name, fields] = log.warn.mock.calls[0] ?? [];
    expect(name).toBe("app.watchWorkerStuck");
    expect(fields).toEqual({ waitedMs: 2_000 });
    expect(calls).toEqual(["flush", "end"]);
    // A second `will-quit` meanwhile stays held and starts no second wait.
    const second = willQuit();
    expect(quit.hold(second)).toBe(true);
    expect(second.defaultPrevented).toBe(true);
    expect(calls).toEqual(["flush", "end"]);
  });

  test("an update ready during the wait still installs: the app exits the usual way, not ended", async () => {
    vi.useFakeTimers();
    const { host: h, calls, update } = host(new Promise<void>(() => undefined));
    const log = { warn: vi.fn() };
    createWatchQuit(h, log, 2_000).hold(willQuit());
    await vi.advanceTimersByTimeAsync(500);
    update.waits = true;
    await vi.advanceTimersByTimeAsync(1_501);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["exit"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toEqual(["exit"]);
  });

  for (const flushMs of [300, 10_000]) {
    test(`an update ready during Chromium's flush (${flushMs} ms) still installs: exit, not end`, async () => {
      vi.useFakeTimers();
      const {
        host: h,
        calls,
        update,
      } = host(
        new Promise<void>(() => undefined),
        () => new Promise<void>((done) => setTimeout(done, flushMs)),
      );
      createWatchQuit(h, { warn: vi.fn() }, 2_000).hold(willQuit());
      await vi.advanceTimersByTimeAsync(2_100);
      expect(calls).toEqual(["flush"]);
      update.waits = true;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toEqual(["flush", "exit"]);
    });
  }

  test("a flush that never answers doesn't keep the app open", async () => {
    vi.useFakeTimers();
    const { host: h, calls } = host(
      new Promise<void>(() => undefined),
      () => new Promise<void>(() => undefined),
    );
    createWatchQuit(h, { warn: vi.fn() }, 2_000).hold(willQuit());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toEqual(["flush"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual(["flush", "end"]);
  });
});

describe("where the app holds its quit for the worker (#4407)", () => {
  test("on macOS it flushes the default session before the end; elsewhere, or with an update waiting, nothing is held", async () => {
    vi.useFakeTimers();
    const platform = vi.spyOn(process, "platform", "get");
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      stand.calls.push("kill");
      return true;
    });
    const log = { warn: vi.fn() };
    try {
      stand.closing = new Promise<void>(() => undefined);
      platform.mockReturnValue("linux");
      const onLinux = willQuit();
      holdQuitForWatchWorker(onLinux, log);
      expect(onLinux.defaultPrevented).toBe(false);

      platform.mockReturnValue("darwin");
      stand.updateWaits = true;
      const forUpdate = willQuit();
      holdQuitForWatchWorker(forUpdate, log);
      expect(forUpdate.defaultPrevented).toBe(false);

      stand.updateWaits = false;
      const onMac = willQuit();
      holdQuitForWatchWorker(onMac, log);
      expect(onMac.defaultPrevented).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(stand.calls).toEqual(["flushStorageData", "flushStore", "kill"]);
      expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
    } finally {
      platform.mockRestore();
      kill.mockRestore();
    }
  });
});
