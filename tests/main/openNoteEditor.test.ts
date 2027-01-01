/**
 * Multi-window and timeout coordination for `createOpenNoteEditor` (#3839):
 * verifies that when two Electron windows hold the same Note (or a second window opens it between
 * `prepareWrite` and `acceptInEditor`), `acceptInEditor` verifies every other window before letting
 * the primary window mutate the document, refusing with `"changed"` if any other window became
 * busy, edited, or newly opened the Note; and that on accept timeout it logs, cancels the renderer
 * request, and returns `"timeout"` so core confirms against the document instead of guessing.
 */
import type { BrowserWindow, IpcMainEvent } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FILES_CHANNELS,
  type OpenNoteWriteReply,
  type OpenNoteWriteRequest,
} from "../../src/shared/bridge";

type IpcListener = (event: IpcMainEvent, payload: unknown) => void;
const ipcListeners = new Map<string, IpcListener[]>();
let focusedWindow: BrowserWindow | null = null;

vi.mock("electron", () => ({
  ipcMain: {
    on(channel: string, listener: IpcListener) {
      const list = ipcListeners.get(channel) ?? [];
      list.push(listener);
      ipcListeners.set(channel, list);
    },
  },
  BrowserWindow: {
    getFocusedWindow: () => focusedWindow,
  },
}));

interface FakeWindow {
  window: BrowserWindow;
  requests: OpenNoteWriteRequest[];
}

function fakeWindow(
  handler: (request: OpenNoteWriteRequest) => OpenNoteWriteReply | null,
  options: { loading?: boolean } = {},
): FakeWindow & { close(): void; setLoading(next: boolean): void } {
  const requests: OpenNoteWriteRequest[] = [];
  let destroyed = false;
  let loading = options.loading ?? false;
  const closedListeners = new Set<() => void>();
  const webContents = {
    isDestroyed: () => destroyed,
    isLoadingMainFrame: () => loading,
    once: () => undefined,
    off: () => undefined,
    send(_channel: string, request: OpenNoteWriteRequest) {
      requests.push(request);
      const reply = handler(request);
      if (!reply) return;
      queueMicrotask(() => {
        const event = { sender: webContents } as unknown as IpcMainEvent;
        for (const listener of ipcListeners.get(FILES_CHANNELS.openNoteWriteReply) ?? []) {
          listener(event, reply);
        }
      });
    },
  };
  const window = {
    isDestroyed: () => destroyed,
    once(event: string, listener: () => void) {
      if (event === "closed") closedListeners.add(listener);
    },
    off(event: string, listener: () => void) {
      if (event === "closed") closedListeners.delete(listener);
    },
    webContents,
  } as unknown as BrowserWindow;
  return {
    window,
    requests,
    close() {
      destroyed = true;
      for (const listener of [...closedListeners]) {
        closedListeners.delete(listener);
        listener();
      }
    },
    setLoading(next: boolean) {
      loading = next;
    },
  };
}

const log = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

afterEach(() => {
  ipcListeners.clear();
  focusedWindow = null;
  log.info.mockClear();
  log.warn.mockClear();
  log.error.mockClear();
});

describe("createOpenNoteEditor multi-window guard and timeout handling (#3839)", () => {
  // protects=when two windows both hold mindId, acceptInEditor verifies the second window first and refuses with "changed" without mutating Window 1 if Window 2 edited or started composing (#3839); fails_when=Window 1 receives accept despite Window 2 returning ok:false
  it("refuses with changed without mutating Window 1 when Window 2 fails verify", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
    const win1 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-1" };
      if (req.kind === "verify") return { kind: "verify", callId: req.callId, ok: true };
      if (req.kind === "accept") return { kind: "accept", callId: req.callId, result: "applied" };
      return null;
    });
    const win2 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-2" };
      if (req.kind === "verify") return { kind: "verify", callId: req.callId, ok: false };
      return null;
    });
    focusedWindow = win1.window;
    const editor = createOpenNoteEditor({
      windows: () => [win1.window, win2.window],
      trusted: () => true,
      log,
    });

    const prep = await editor.prepareWrite("mind-1");
    expect(prep).toEqual({ open: true, busy: false, token: "tok-1" });

    const outcome = await editor.acceptInEditor({
      mindId: "mind-1",
      request: "req-1",
      token: "tok-1",
      stateVector: new Uint8Array([0]),
      changed: 1,
      added: 0,
      tables: 0,
    });
    expect(outcome).toBe("changed");
    expect(win2.requests.some((req) => req.kind === "verify" && req.token === "tok-2")).toBe(true);
    expect(win1.requests.some((req) => req.kind === "accept")).toBe(false);
    // Primary token is released via one-way cancel without generating spurious unexpectedReply logs.
    expect(win1.requests.some((req) => req.kind === "cancel" && req.token === "tok-1")).toBe(true);
    expect(log.warn).not.toHaveBeenCalled();
  });

  // protects=when Window 2 verifies clean (ok: true), acceptInEditor proceeds to Window 1 and returns applied (#3839); fails_when=two clean windows fail to apply
  it("applies in Window 1 once Window 2 verifies clean", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
    const win1 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-a" };
      if (req.kind === "accept") return { kind: "accept", callId: req.callId, result: "applied" };
      return { kind: "verify", callId: req.callId, ok: true };
    });
    const win2 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-b" };
      if (req.kind === "verify") return { kind: "verify", callId: req.callId, ok: true };
      return null;
    });
    focusedWindow = win1.window;
    const editor = createOpenNoteEditor({
      windows: () => [win1.window, win2.window],
      trusted: () => true,
      log,
    });

    const prep = await editor.prepareWrite("mind-2");
    expect(prep).toEqual({ open: true, busy: false, token: "tok-a" });
    const outcome = await editor.acceptInEditor({
      mindId: "mind-2",
      request: "req-2",
      token: "tok-a",
      stateVector: new Uint8Array([0]),
      changed: 1,
      added: 0,
      tables: 0,
    });
    expect(outcome).toBe("applied");
    expect(win2.requests.some((req) => req.kind === "verify" && req.token === "tok-b")).toBe(true);
    expect(win1.requests.some((req) => req.kind === "accept")).toBe(true);
  });

  // protects=if a second window opens mindId between prepareWrite and acceptInEditor, acceptInEditor detects it and refuses with changed without mutating Window 1 (#3839); fails_when=newly opened window is missed
  it("refuses with changed if a second window opens the Note between prepare and accept", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
    let win2Open = false;
    const win1 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-x" };
      if (req.kind === "accept") return { kind: "accept", callId: req.callId, result: "applied" };
      if (req.kind === "verify") return { kind: "verify", callId: req.callId, ok: true };
      return null;
    });
    const win2 = fakeWindow((req) => {
      if (req.kind === "prepare") {
        return win2Open
          ? { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-late" }
          : { kind: "prepare", callId: req.callId, open: false };
      }
      if (req.kind === "verify") return { kind: "verify", callId: req.callId, ok: true };
      return null;
    });
    focusedWindow = win1.window;
    const editor = createOpenNoteEditor({
      windows: () => [win1.window, win2.window],
      trusted: () => true,
      log,
    });

    const prep = await editor.prepareWrite("mind-3");
    expect(prep).toEqual({ open: true, busy: false, token: "tok-x" });
    win2Open = true;
    const outcome = await editor.acceptInEditor({
      mindId: "mind-3",
      request: "req-3",
      token: "tok-x",
      stateVector: new Uint8Array([0]),
      changed: 1,
      added: 0,
      tables: 0,
    });
    expect(outcome).toBe("changed");
    expect(win1.requests.some((req) => req.kind === "accept")).toBe(false);
    expect(win2.requests.some((req) => req.kind === "cancel" && req.token === "tok-late")).toBe(
      true,
    );
    expect(log.warn).not.toHaveBeenCalled();
  });

  // protects=when acceptInEditor times out waiting for the renderer reply, main returns "timeout" (never guessing "changed"), logs the timeout, and sends a cancel message so a slow renderer will not apply late (#3839); fails_when=timeout assumes changed or skips cancel
  it("returns timeout, logs warning, and sends cancel to the renderer when accept times out", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
    const win1 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-to" };
      // Never replies to "accept".
      return null;
    });
    focusedWindow = win1.window;
    const editor = createOpenNoteEditor({
      windows: () => [win1.window],
      trusted: () => true,
      log,
      acceptTimeoutMs: 40,
    });

    const prep = await editor.prepareWrite("mind-timeout");
    expect(prep).toEqual({ open: true, busy: false, token: "tok-to" });

    const outcome = await editor.acceptInEditor({
      mindId: "mind-timeout",
      request: "req-timeout",
      token: "tok-to",
      stateVector: new Uint8Array([0]),
      changed: 1,
      added: 0,
      tables: 0,
    });
    expect(outcome).toBe("timeout");
    expect(log.warn).toHaveBeenCalledWith(
      "openNoteEditor.timeout",
      expect.objectContaining({ kind: "accept", mindId: "mind-timeout", timeoutMs: 40 }),
    );
    expect(
      win1.requests.some(
        (req) =>
          req.kind === "cancel" &&
          req.mindId === "mind-timeout" &&
          req.request === "req-timeout" &&
          req.token === "tok-to",
      ),
    ).toBe(true);
  });

  // protects=when a live window times out on prepareWrite, main returns busy instead of open: false so a slow or composing renderer cannot look like a closed Note, while confirmed closed or not-open windows still return open: false (#3839); fails_when=prepare timeout returns open: false
  it("returns busy instead of open: false when a live window times out on prepareWrite, while keeping open: false for confirmed absence", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");

    // 1. Live window never answers prepare -> must fail closed as busy, never open: false.
    const hung = fakeWindow(() => null);
    focusedWindow = hung.window;
    const editorHung = createOpenNoteEditor({
      windows: () => [hung.window],
      trusted: () => true,
      log,
      prepareTimeoutMs: 40,
    });
    expect(await editorHung.prepareWrite("mind-hung")).toEqual({ open: true, busy: true });
    expect(log.warn).toHaveBeenCalledWith(
      "openNoteEditor.timeout",
      expect.objectContaining({ kind: "prepare", mindId: "mind-hung", timeoutMs: 40 }),
    );

    // 2. One ready window + one hung window -> must return busy and release the ready window's token.
    const readyWin = fakeWindow((req) =>
      req.kind === "prepare"
        ? { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-rel" }
        : null,
    );
    const slowWin = fakeWindow(() => null);
    const editorMixed = createOpenNoteEditor({
      windows: () => [readyWin.window, slowWin.window],
      trusted: () => true,
      log,
      prepareTimeoutMs: 40,
    });
    expect(await editorMixed.prepareWrite("mind-mixed")).toEqual({ open: true, busy: true });
    expect(readyWin.requests.some((req) => req.kind === "cancel" && req.token === "tok-rel")).toBe(
      true,
    );

    // 3. Window closes during prepare -> confirmed absence -> open: false.
    const closing = fakeWindow(() => null);
    const editorClosing = createOpenNoteEditor({
      windows: () => [closing.window],
      trusted: () => true,
      log,
      prepareTimeoutMs: 200,
    });
    const pendingClose = editorClosing.prepareWrite("mind-closed");
    queueMicrotask(() => closing.close());
    expect(await pendingClose).toEqual({ open: false });

    // 4. Live window explicitly confirms not open -> open: false.
    const confirmedClosed = fakeWindow((req) =>
      req.kind === "prepare" ? { kind: "prepare", callId: req.callId, open: false } : null,
    );
    const editorConfirmed = createOpenNoteEditor({
      windows: () => [confirmedClosed.window],
      trusted: () => true,
      log,
      prepareTimeoutMs: 40,
    });
    expect(await editorConfirmed.prepareWrite("mind-absent")).toEqual({ open: false });
  });

  // protects=when acceptInEditor's AbortSignal aborts while an accept is in flight, main sends kind:"cancel" over the existing openNoteWriteRequest channel and reconciles the renderer's reply (changed when cancel beats apply, applied when apply already ran, timeout only when the renderer stays hung past cancelSettleMs) (#4392); fails_when=abort is ignored, opens a new channel, or discards an already-applied reply
  it("propagates acceptInEditor abort as kind:cancel over the existing channel and reconciles changed, applied, and hung replies", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");

    const emitReply = (window: BrowserWindow, reply: OpenNoteWriteReply) => {
      const event = { sender: window.webContents } as unknown as IpcMainEvent;
      for (const listener of ipcListeners.get(FILES_CHANNELS.openNoteWriteReply) ?? []) {
        listener(event, reply);
      }
    };

    // 1. Cancel arrives in time: renderer refuses with "changed" on receiving kind:"cancel".
    let pendingAcceptCallId = "";
    const winCancelWins = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-c1" };
      if (req.kind === "accept") {
        pendingAcceptCallId = req.callId;
        return null;
      }
      if (req.kind === "cancel" && req.request === "req-c1" && pendingAcceptCallId) {
        return { kind: "accept", callId: pendingAcceptCallId, result: "changed" };
      }
      return null;
    });
    focusedWindow = winCancelWins.window;
    const editor1 = createOpenNoteEditor({
      windows: () => [winCancelWins.window],
      trusted: () => true,
      log,
      acceptTimeoutMs: 5_000,
      cancelSettleMs: 200,
    });
    expect(await editor1.prepareWrite("mind-c1")).toEqual({
      open: true,
      busy: false,
      token: "tok-c1",
    });
    const abort1 = new AbortController();
    const pending1 = editor1.acceptInEditor(
      {
        mindId: "mind-c1",
        request: "req-c1",
        token: "tok-c1",
        stateVector: new Uint8Array([0]),
        changed: 0,
        added: 1,
        tables: 0,
      },
      abort1.signal,
    );
    await Promise.resolve();
    abort1.abort();
    expect(await pending1).toBe("changed");
    expect(
      winCancelWins.requests.some(
        (req) =>
          req.kind === "cancel" &&
          req.mindId === "mind-c1" &&
          req.request === "req-c1" &&
          req.token === "tok-c1",
      ),
    ).toBe(true);
    expect(log.warn).not.toHaveBeenCalled();

    // 2. Cancel races apply and apply already ran: renderer replies "applied" after cancel is sent.
    let appliedCallId = "";
    const winApplyWins = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-c2" };
      if (req.kind === "accept") {
        appliedCallId = req.callId;
        return null;
      }
      return null;
    });
    focusedWindow = winApplyWins.window;
    const editor2 = createOpenNoteEditor({
      windows: () => [winApplyWins.window],
      trusted: () => true,
      log,
      acceptTimeoutMs: 5_000,
      cancelSettleMs: 200,
    });
    await editor2.prepareWrite("mind-c2");
    const abort2 = new AbortController();
    const pending2 = editor2.acceptInEditor(
      {
        mindId: "mind-c2",
        request: "req-c2",
        token: "tok-c2",
        stateVector: new Uint8Array([0]),
        changed: 0,
        added: 1,
        tables: 0,
      },
      abort2.signal,
    );
    await Promise.resolve();
    abort2.abort();
    expect(
      winApplyWins.requests.some(
        (req) => req.kind === "cancel" && req.request === "req-c2" && req.token === "tok-c2",
      ),
    ).toBe(true);
    emitReply(winApplyWins.window, { kind: "accept", callId: appliedCallId, result: "applied" });
    expect(await pending2).toBe("applied");

    // 3. Hung renderer never replies after cancel: bounded by cancelSettleMs -> "timeout".
    const winHung = fakeWindow((req) =>
      req.kind === "prepare"
        ? { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-c3" }
        : null,
    );
    focusedWindow = winHung.window;
    const editor3 = createOpenNoteEditor({
      windows: () => [winHung.window],
      trusted: () => true,
      log,
      acceptTimeoutMs: 5_000,
      cancelSettleMs: 30,
    });
    await editor3.prepareWrite("mind-c3");
    const abort3 = new AbortController();
    const pending3 = editor3.acceptInEditor(
      {
        mindId: "mind-c3",
        request: "req-c3",
        token: "tok-c3",
        stateVector: new Uint8Array([0]),
        changed: 0,
        added: 1,
        tables: 0,
      },
      abort3.signal,
    );
    await Promise.resolve();
    abort3.abort();
    expect(await pending3).toBe("timeout");
    expect(
      winHung.requests.filter((req) => req.kind === "cancel" && req.request === "req-c3"),
    ).toHaveLength(1);
  });

  // protects=when prepareWrite's AbortSignal aborts before or during prepare, it fails closed as busy and releases any acquired token (#4392); fails_when=aborted prepare returns open:false or leaks tokens
  it("fails closed as busy and releases ready tokens when prepareWrite is aborted", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
    const win = fakeWindow(() => null);
    focusedWindow = win.window;
    const editor = createOpenNoteEditor({
      windows: () => [win.window],
      trusted: () => true,
      log,
      prepareTimeoutMs: 5_000,
    });
    const abort = new AbortController();
    const pending = editor.prepareWrite("mind-prep-abort", abort.signal);
    await Promise.resolve();
    abort.abort();
    expect(await pending).toEqual({ open: true, busy: true });
  });

  // protects=when a second window opens the Note after prepareWrite and closes during the pre-accept check (both with switch off / no AbortSignal and with AbortSignal), acceptInEditor lets Window 1's accept go through instead of refusing as changed (#4392); fails_when=closing late window is treated as changed or busy
  it.each([false, true] as const)(
    "lets accept go through when a window that opened the Note after prepareWrite closes during the pre-accept check (withSignal=%s)",
    async (withSignal) => {
      const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
      let win2Open = false;
      const win1 = fakeWindow((req) => {
        if (req.kind === "prepare")
          return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-go" };
        if (req.kind === "accept") return { kind: "accept", callId: req.callId, result: "applied" };
        if (req.kind === "verify") return { kind: "verify", callId: req.callId, ok: true };
        return null;
      });
      const win2 = fakeWindow((req) => {
        if (req.kind === "prepare") {
          if (!win2Open) return { kind: "prepare", callId: req.callId, open: false };
          // Window opened the Note after prepareWrite, then closes before answering the pre-accept check.
          queueMicrotask(() => win2.close());
          return null;
        }
        return null;
      });
      focusedWindow = win1.window;
      const editor = createOpenNoteEditor({
        windows: () => [win1.window, win2.window],
        trusted: () => true,
        log,
      });

      const prep = await editor.prepareWrite("mind-late-close");
      expect(prep).toEqual({ open: true, busy: false, token: "tok-go" });

      win2Open = true;
      const abort = withSignal ? new AbortController() : undefined;
      const outcome = await editor.acceptInEditor(
        {
          mindId: "mind-late-close",
          request: "req-late-close",
          token: "tok-go",
          stateVector: new Uint8Array([0]),
          changed: 1,
          added: 0,
          tables: 0,
        },
        abort?.signal,
      );
      expect(outcome).toBe("applied");
      expect(win1.requests.some((req) => req.kind === "accept")).toBe(true);
      expect(win1.requests.some((req) => req.kind === "cancel")).toBe(false);
      expect(log.warn).toHaveBeenCalledWith(
        "openNoteEditor.windowGone",
        expect.objectContaining({ kind: "prepare", mindId: "mind-late-close" }),
      );
    },
  );

  // protects=a newly opened window whose renderer page is still loading cannot hold an open Note or answer openNoteWriteRequest IPC yet, so prepareWrite and acceptInEditor skip it instead of timing out for 5 seconds as busy; fails_when=a loading window receives prepare IPC and causes openNoteEditor.timeout
  it("skips a second window whose main frame is still loading instead of timing out as busy", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
    const win1 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-1" };
      if (req.kind === "accept") return { kind: "accept", callId: req.callId, result: "applied" };
      return null;
    });
    const loadingWin = fakeWindow(() => null, { loading: true });
    focusedWindow = win1.window;
    const editor = createOpenNoteEditor({
      windows: () => [win1.window, loadingWin.window],
      trusted: () => true,
      log,
      prepareTimeoutMs: 40,
    });

    const prep = await editor.prepareWrite("mind-loading");
    expect(prep).toEqual({ open: true, busy: false, token: "tok-1" });
    expect(loadingWin.requests).toEqual([]);

    const outcome = await editor.acceptInEditor({
      mindId: "mind-loading",
      request: "req-loading",
      token: "tok-1",
      stateVector: new Uint8Array([0]),
      changed: 1,
      added: 0,
      tables: 0,
    });
    expect(outcome).toBe("applied");
    expect(loadingWin.requests).toEqual([]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  // protects=a secondary window that already held a prepared token and began reloading before acceptInEditor stays in the verification pass and refuses acceptance instead of being skipped; fails_when=a reloading prepared window is dropped from verification
  it("still verifies a prepared secondary window that starts reloading before accept", async () => {
    const { createOpenNoteEditor } = await import("../../src/main/openNoteEditor");
    const win1 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-1" };
      if (req.kind === "accept") return { kind: "accept", callId: req.callId, result: "applied" };
      return null;
    });
    const win2 = fakeWindow((req) => {
      if (req.kind === "prepare")
        return { kind: "prepare", callId: req.callId, open: true, busy: false, token: "tok-2" };
      // Reloading window never answers verify.
      return null;
    });
    focusedWindow = win1.window;
    const editor = createOpenNoteEditor({
      windows: () => [win1.window, win2.window],
      trusted: () => true,
      log,
      prepareTimeoutMs: 40,
    });

    expect(await editor.prepareWrite("mind-reload")).toEqual({
      open: true,
      busy: false,
      token: "tok-1",
    });
    win2.setLoading(true);
    const outcome = await editor.acceptInEditor({
      mindId: "mind-reload",
      request: "req-reload",
      token: "tok-1",
      stateVector: new Uint8Array([0]),
      changed: 1,
      added: 0,
      tables: 0,
    });
    expect(outcome).toBe("changed");
    expect(win2.requests.some((req) => req.kind === "verify" && req.token === "tok-2")).toBe(true);
    expect(win1.requests.some((req) => req.kind === "accept")).toBe(false);
  });
});
