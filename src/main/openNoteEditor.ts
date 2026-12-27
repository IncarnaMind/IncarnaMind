/**
 * Coordinates immediate outside-agent writes with any renderer window currently showing a mounted
 * editable Note editor (#3839), so in-flight typing and IME compositions are never overwritten or
 * interrupted while keeping `src/core` free of Electron imports.
 */
import { randomUUID } from "node:crypto";
import { BrowserWindow, type IpcMainEvent } from "electron";
import type {
  Logger,
  OpenNoteAcceptInput,
  OpenNoteAcceptResult,
  OpenNoteEditor,
  OpenNotePrepareResult,
} from "../core/adapters";
import { createOpenNoteWindowIpc } from "./openNoteEditorAsk";

const PREPARE_TIMEOUT_MS = 5_000;
const ACCEPT_TIMEOUT_MS = 10_000;
const CANCEL_SETTLE_MS = 2_000;
const TOKEN_TTL_MS = 60_000;

interface TokenOwner {
  mindId: string;
  window: BrowserWindow;
  others: { window: BrowserWindow; token: string }[];
  timer: ReturnType<typeof setTimeout>;
}

export interface OpenNoteEditorOptions {
  windows(): BrowserWindow[];
  trusted(event: IpcMainEvent): boolean;
  log: Logger;
  prepareTimeoutMs?: number;
  acceptTimeoutMs?: number;
  cancelSettleMs?: number;
}

export function createOpenNoteEditor({
  windows,
  trusted,
  log,
  prepareTimeoutMs = PREPARE_TIMEOUT_MS,
  acceptTimeoutMs = ACCEPT_TIMEOUT_MS,
  cancelSettleMs = CANCEL_SETTLE_MS,
}: OpenNoteEditorOptions): OpenNoteEditor {
  const tokenOwners = new Map<string, TokenOwner>();
  const { askWindow, releaseRemote, cancelRemote } = createOpenNoteWindowIpc({ trusted, log });

  const releaseToken = (token: string) => {
    const owner = tokenOwners.get(token);
    if (!owner) return;
    clearTimeout(owner.timer);
    tokenOwners.delete(token);
  };

  const rememberToken = (
    token: string,
    mindId: string,
    window: BrowserWindow,
    others: { window: BrowserWindow; token: string }[],
  ) => {
    releaseToken(token);
    const timer = setTimeout(() => tokenOwners.delete(token), TOKEN_TTL_MS);
    timer.unref?.();
    tokenOwners.set(token, { mindId, window, others, timer });
  };

  const orderedWindows = (keep?: (window: BrowserWindow) => boolean): BrowserWindow[] => {
    // A window still loading its page can't hold an open editor or answer IPC yet, unless it
    // already holds a prepared token from before a reload began.
    const live = windows().filter(
      (each) =>
        !each.isDestroyed() &&
        !each.webContents.isDestroyed() &&
        (!each.webContents.isLoadingMainFrame() || keep?.(each) === true),
    );
    const focused = BrowserWindow.getFocusedWindow();
    if (!focused) return live;
    return [...live.filter((each) => each === focused), ...live.filter((each) => each !== focused)];
  };

  return {
    async prepareWrite(mindId: string, signal?: AbortSignal): Promise<OpenNotePrepareResult> {
      if (signal?.aborted) return { open: true, busy: true };
      const live = orderedWindows();
      if (live.length === 0) return { open: false };
      const resolveAbort = signal ? ({ signal, mode: "resolve" } as const) : undefined;
      const answers = await Promise.all(
        live.map(async (window) => {
          const callId = randomUUID();
          const reply = await askWindow(
            window,
            { kind: "prepare", callId, mindId },
            prepareTimeoutMs,
            { kind: "prepare", callId, open: true, busy: true },
            { kind: "prepare", callId, open: false },
            resolveAbort,
          );
          return { window, reply };
        }),
      );
      const ready: { window: BrowserWindow; token: string }[] = [];
      let busy = false;
      for (const { window, reply } of answers) {
        if (reply.kind !== "prepare" || !reply.open) continue;
        if (reply.busy) busy = true;
        else ready.push({ window, token: reply.token });
      }
      if (busy || signal?.aborted) {
        for (const item of ready) releaseRemote(item.window, mindId, item.token);
        return { open: true, busy: true };
      }
      const [primary, ...others] = ready;
      if (!primary) return { open: false };
      rememberToken(primary.token, mindId, primary.window, others);
      return { open: true, busy: false, token: primary.token };
    },

    async acceptInEditor(
      input: OpenNoteAcceptInput,
      signal?: AbortSignal,
    ): Promise<OpenNoteAcceptResult> {
      const owner = tokenOwners.get(input.token);
      releaseToken(input.token);
      if (!owner || owner.mindId !== input.mindId) return "not-open";
      const releaseAllOthers = () => {
        for (const other of owner.others) releaseRemote(other.window, input.mindId, other.token);
      };
      if (signal?.aborted) {
        releaseRemote(owner.window, input.mindId, input.token);
        releaseAllOthers();
        return "changed";
      }
      if (owner.window.isDestroyed() || owner.window.webContents.isDestroyed()) {
        releaseAllOthers();
        return "not-open";
      }
      const otherTokens = new Map(owner.others.map((each) => [each.window, each.token]));
      const otherLive = orderedWindows((window) => otherTokens.has(window)).filter(
        (window) => window !== owner.window,
      );
      const resolveAbort = signal ? ({ signal, mode: "resolve" } as const) : undefined;
      const checks = await Promise.all(
        otherLive.map(async (window) => {
          const otherToken = otherTokens.get(window);
          if (otherToken !== undefined) {
            const callId = randomUUID();
            const reply = await askWindow(
              window,
              { kind: "verify", callId, mindId: input.mindId, token: otherToken },
              prepareTimeoutMs,
              { kind: "verify", callId, ok: false },
              { kind: "verify", callId, ok: false },
              resolveAbort,
            );
            return reply.kind === "verify" && reply.ok;
          }
          // Window didn't hold `mindId` at prepareWrite (or opened since): refuse if it now holds it.
          const callId = randomUUID();
          const reply = await askWindow(
            window,
            { kind: "prepare", callId, mindId: input.mindId },
            prepareTimeoutMs,
            { kind: "prepare", callId, open: true, busy: true },
            { kind: "prepare", callId, open: false },
            resolveAbort,
          );
          if (reply.kind === "prepare" && reply.open) {
            if (!reply.busy) releaseRemote(window, input.mindId, reply.token);
            return false;
          }
          return true;
        }),
      );
      if (signal?.aborted || checks.some((ok) => !ok)) {
        releaseRemote(owner.window, input.mindId, input.token);
        return "changed";
      }
      const callId = randomUUID();
      let sentCancel = false;
      const sendCancelOnce = () => {
        if (sentCancel) return;
        sentCancel = true;
        cancelRemote(owner.window, input.mindId, input.request, input.token);
      };
      const reply = await askWindow(
        owner.window,
        { kind: "accept", callId, ...input },
        acceptTimeoutMs,
        { kind: "accept", callId, result: "timeout" },
        { kind: "accept", callId, result: "timeout" },
        signal
          ? {
              signal,
              mode: "cancel",
              onAbort: sendCancelOnce,
              settleMs: Math.min(acceptTimeoutMs, cancelSettleMs),
            }
          : undefined,
      );
      if (reply.kind !== "accept") {
        sendCancelOnce();
        return "timeout";
      }
      if (reply.result === "timeout") {
        sendCancelOnce();
      }
      return reply.result;
    },
  };
}
