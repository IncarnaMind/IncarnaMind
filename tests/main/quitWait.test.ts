import { describe, expect, test, vi } from "vitest";
import { createQuitWait, type QuitWaitCore } from "../../src/main/quitWait";
import { restartToInstall } from "../../src/main/updateRestart";

function gate() {
  let open: () => void = () => undefined;
  const shut = new Promise<void>((done) => {
    open = done;
  });
  return { shut, open };
}

function fakeCore(files: Promise<void> | null, decks: Promise<void> | null = null) {
  const calls: string[] = [];
  const core: QuitWaitCore = {
    writingDecks: () => {
      calls.push("writingDecks");
      return decks;
    },
    closingFiles: () => {
      calls.push("closingFiles");
      return files;
    },
    markFilesUnfinished: async () => {
      calls.push("markFilesUnfinished");
    },
  };
  return { core, calls };
}

const log = { warn: vi.fn(), exception: vi.fn() };

const willQuit = () => {
  const event = { defaultPrevented: false, preventDefault: () => (event.defaultPrevented = true) };
  return event;
};

describe("the quit waits for what the core still writes (#1741)", () => {
  test("a quit with nothing being written is not held", () => {
    const { core } = fakeCore(null);
    const wait = createQuitWait(() => core, log);
    const quit = vi.fn();
    const event = willQuit();

    expect(wait.hold(event, quit)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(quit).not.toHaveBeenCalled();
  });

  test("a quit with files being written is held once, then quits again with nothing held", async () => {
    const files = gate();
    const { core, calls } = fakeCore(files.shut);
    const wait = createQuitWait(() => core, log);
    const quit = vi.fn();
    const first = willQuit();

    expect(wait.hold(first, quit)).toBe(true);
    expect(first.defaultPrevented).toBe(true);
    files.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    const again = willQuit();
    expect(wait.hold(again, quit)).toBe(false);
    expect(again.defaultPrevented).toBe(false);
    expect(calls.filter((call) => call === "closingFiles")).toHaveLength(1);
  });

  // protects=the app ends when its files are closed at once; fails_when=quit is asked for in the turn that held `will-quit`, which Electron ignores
  test("files that finish at once still quit, once the held event is over", async () => {
    const { core } = fakeCore(Promise.resolve());
    const wait = createQuitWait(() => core, log);
    const quit = vi.fn();

    expect(wait.hold(willQuit(), quit)).toBe(true);
    for (let turn = 0; turn < 100; turn++) await Promise.resolve();
    expect(quit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  test("a second quit while it waits is held too, and the wait doesn't start again", async () => {
    const files = gate();
    const { core, calls } = fakeCore(files.shut);
    const wait = createQuitWait(() => core, log);
    const quit = vi.fn();

    wait.hold(willQuit(), quit);
    const second = willQuit();
    expect(wait.hold(second, quit)).toBe(true);
    expect(second.defaultPrevented).toBe(true);
    files.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 5));

    expect(quit).toHaveBeenCalledTimes(1);
    expect(calls.filter((call) => call === "closingFiles")).toHaveLength(1);
  });

  test("deck edits and conversation files are waited for together", async () => {
    const files = gate();
    const decks = gate();
    const { core } = fakeCore(files.shut, decks.shut);
    const wait = createQuitWait(() => core, log);
    const quit = vi.fn();

    wait.hold(willQuit(), quit);
    files.open();
    await new Promise((done) => setTimeout(done, 5));
    expect(quit).not.toHaveBeenCalled();
    decks.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  test("past the limit it marks what is unfinished and quits", async () => {
    const { core, calls } = fakeCore(new Promise<void>(() => undefined));
    const wait = createQuitWait(() => core, log, 20);
    const quit = vi.fn();

    wait.hold(willQuit(), quit);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));

    expect(calls).toContain("markFilesUnfinished");
    expect(log.warn).toHaveBeenCalledWith("app.quitWaitTimedOut", { limitMs: 20 });
  });

  test("installing an update waits before quitting to install, and its quit is not held", async () => {
    const files = gate();
    const { core } = fakeCore(files.shut);
    const wait = createQuitWait(() => core, log);
    const order: string[] = [];

    const installing = restartToInstall(
      { quitAndInstall: () => order.push("quitAndInstall") },
      async () => {
        order.push("settleQuit");
        await wait.beforeOwnExit();
        order.push("filesSettled");
        return true;
      },
      { releaseSingleInstanceLock: () => undefined },
      "darwin",
    );
    await new Promise((done) => setTimeout(done, 5));
    expect(order).toEqual(["settleQuit"]);
    files.open();
    await installing;

    expect(order).toEqual(["settleQuit", "filesSettled", "quitAndInstall"]);
    const event = willQuit();
    expect(wait.hold(event, vi.fn())).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  test("an update restart waiting for the files owns the exit: a quit meanwhile adds no quit of its own", async () => {
    const files = gate();
    const { core } = fakeCore(files.shut);
    const wait = createQuitWait(() => core, log);
    const order: string[] = [];
    const quit = () => order.push("app.quit");

    const installing = restartToInstall(
      { quitAndInstall: () => order.push("quitAndInstall") },
      async () => {
        await wait.beforeOwnExit();
        return true;
      },
      { releaseSingleInstanceLock: () => undefined },
      "darwin",
    );
    const asked = willQuit();
    expect(wait.hold(asked, quit)).toBe(true);
    expect(asked.defaultPrevented).toBe(true);
    files.open();
    await installing;
    await new Promise((done) => setTimeout(done, 5));

    expect(order).toEqual(["quitAndInstall"]);
  });

  test("a quit held before an update restart began waiting is left to that restart", async () => {
    const files = gate();
    const { core } = fakeCore(files.shut);
    const wait = createQuitWait(() => core, log);
    const order: string[] = [];

    wait.hold(willQuit(), () => order.push("app.quit"));
    const exiting = wait.beforeOwnExit().then(() => order.push("own exit"));
    files.open();
    await exiting;
    await new Promise((done) => setTimeout(done, 5));

    expect(order).toEqual(["own exit"]);
  });

  // protects=will-quit waits for async core.close() before exiting, calls close once, and never holds an update-install quit; fails_when=will-quit exits before core.close() resolves or holds an update install
  test("holdClose holds a normal quit until core.close() settles, and skips holding during an update install", async () => {
    const closed = gate();
    const close = vi.fn(() => closed.shut);
    const { core } = fakeCore(null);
    core.close = close;
    const wait = createQuitWait(() => core, log);
    const quit = vi.fn();

    const first = willQuit();
    expect(wait.holdClose(first, quit)).toBe(true);
    expect(first.defaultPrevented).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);

    const second = willQuit();
    expect(wait.holdClose(second, quit)).toBe(true);
    expect(second.defaultPrevented).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);

    closed.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));

    const after = willQuit();
    expect(wait.holdClose(after, quit)).toBe(false);
    expect(after.defaultPrevented).toBe(false);

    const updateClose = vi.fn(() => gate().shut);
    const { core: updateCore } = fakeCore(null);
    updateCore.close = updateClose;
    const updateWait = createQuitWait(() => updateCore, log);
    const updateEvent = willQuit();
    expect(updateWait.holdClose(updateEvent, vi.fn(), true)).toBe(false);
    expect(updateEvent.defaultPrevented).toBe(false);
    expect(updateClose).toHaveBeenCalledTimes(1);
  });

  // protects=a hanging core.close() does not leave the app running forever with no window after will-quit; fails_when=holdClose waits forever or takes a second full limitMs after hold()
  test("holdClose quits once limitMs passes when close() never settles, sharing one limit with hold()", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      const exception = vi.fn();
      const { core } = fakeCore(null);
      core.close = () => new Promise<void>(() => undefined);
      const wait = createQuitWait(() => core, { warn, exception }, 100);
      const quit = vi.fn();

      expect(wait.holdClose(willQuit(), quit)).toBe(true);
      await vi.advanceTimersByTimeAsync(99);
      expect(quit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(quit).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("app.quitCloseTimedOut", { limitMs: 100 });
      expect(wait.holdClose(willQuit(), quit)).toBe(false);

      // Combined hold() + holdClose() share one limitMs rather than waiting 2 * limitMs.
      const files = gate();
      const sharedWarn = vi.fn();
      const { core: sharedCore } = fakeCore(files.shut);
      sharedCore.close = () => new Promise<void>(() => undefined);
      const sharedWait = createQuitWait(() => sharedCore, { warn: sharedWarn, exception }, 100);
      const sharedQuit = vi.fn();

      expect(sharedWait.hold(willQuit(), sharedQuit)).toBe(true);
      await vi.advanceTimersByTimeAsync(60);
      files.open();
      await vi.advanceTimersByTimeAsync(1);
      expect(sharedQuit).toHaveBeenCalledTimes(1);

      const closeQuit = vi.fn();
      expect(sharedWait.holdClose(willQuit(), closeQuit)).toBe(true);
      await vi.advanceTimersByTimeAsync(38);
      expect(closeQuit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3);
      expect(closeQuit).toHaveBeenCalledTimes(1);
      expect(sharedWarn).toHaveBeenCalledWith("app.quitCloseTimedOut", { limitMs: 100 });
    } finally {
      vi.useRealTimers();
    }
  });

  // protects=a rejecting core.close() is logged and still quits with no unhandled rejection; fails_when=rejection leaves an unhandled rejection or prevents quit
  test("holdClose logs a rejecting close() and still quits without an unhandled rejection", async () => {
    const warn = vi.fn();
    const exception = vi.fn();
    const boom = new Error("close blew up");
    const { core } = fakeCore(null);
    core.close = () => Promise.reject(boom);
    const wait = createQuitWait(() => core, { warn, exception }, 200);
    const quit = vi.fn();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      expect(wait.holdClose(willQuit(), quit)).toBe(true);
      await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1), { timeout: 1_000 });
      await new Promise((done) => setTimeout(done, 10));
      expect(exception).toHaveBeenCalledWith("app.quitCloseFailed", boom);
      expect(warn).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a failed update's own exit closes the core once, and a stuck close ends at the limit", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      const { core } = fakeCore(null);
      const close = vi.fn(() => new Promise<void>(() => undefined));
      core.close = close;
      const wait = createQuitWait(() => core, { warn, exception: vi.fn() }, 50);
      let ended = false;
      void wait.closeBeforeOwnExit().then(() => {
        ended = true;
      });
      await vi.advanceTimersByTimeAsync(49);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(ended).toBe(true);
      expect(warn).toHaveBeenCalledWith("app.quitCloseTimedOut", { limitMs: 50 });
      expect(wait.holdClose(willQuit(), vi.fn())).toBe(false);
      await wait.closeBeforeOwnExit();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
