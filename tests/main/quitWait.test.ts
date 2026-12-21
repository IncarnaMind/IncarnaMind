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
});
