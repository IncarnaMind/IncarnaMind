import { randomUUID } from "node:crypto";
import { type BrowserWindow, type IpcMainEvent, ipcMain } from "electron";
import type { Logger } from "../core/adapters";
import {
  FILES_CHANNELS,
  type OpenNoteWriteReply,
  type OpenNoteWriteRequest,
} from "../shared/bridge";

interface PendingCall {
  window: BrowserWindow;
  resolve(reply: OpenNoteWriteReply): void;
  cleanup(): void;
}

export type AskAbortOption =
  | { signal: AbortSignal; mode: "resolve" }
  | { signal: AbortSignal; mode: "cancel"; onAbort(): void; settleMs: number };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isReply(value: unknown): value is OpenNoteWriteReply {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.callId !== "string") return false;
  if (record.kind === "prepare") {
    if (record.open === false) return true;
    if (record.open === true && record.busy === true) return true;
    return record.open === true && record.busy === false && typeof record.token === "string";
  }
  if (record.kind === "verify") {
    return typeof record.ok === "boolean";
  }
  if (record.kind === "accept") {
    return (
      record.result === "applied" ||
      record.result === "changed" ||
      record.result === "held" ||
      record.result === "failed" ||
      record.result === "not-open"
    );
  }
  return false;
}

/** Handles request/reply IPC and one-way cancels for `createOpenNoteEditor` (#3839, #4392). */
export function createOpenNoteWindowIpc(options: {
  trusted(event: IpcMainEvent): boolean;
  log: Logger;
}) {
  const { trusted, log } = options;
  const pending = new Map<string, PendingCall>();

  ipcMain.on(FILES_CHANNELS.openNoteWriteReply, (event, payload: unknown) => {
    if (!trusted(event)) {
      log.warn("openNoteEditor.untrustedReply");
      return;
    }
    if (!isReply(payload)) {
      log.warn("openNoteEditor.invalidReply");
      return;
    }
    const entry = pending.get(payload.callId);
    if (!entry) {
      log.warn("openNoteEditor.unexpectedReply", {
        callId: payload.callId,
        kind: payload.kind,
      });
      return;
    }
    if (entry.window.isDestroyed() || entry.window.webContents !== event.sender) {
      log.warn("openNoteEditor.senderMismatch", {
        callId: payload.callId,
        kind: payload.kind,
      });
      return;
    }
    entry.cleanup();
    entry.resolve(payload);
  });

  const askWindow = (
    window: BrowserWindow,
    request: OpenNoteWriteRequest,
    timeoutMs: number,
    fallback: OpenNoteWriteReply,
    goneFallback: OpenNoteWriteReply = fallback,
    abort?: AskAbortOption,
  ): Promise<OpenNoteWriteReply> => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      log.warn("openNoteEditor.windowDestroyed", {
        kind: request.kind,
        mindId: request.mindId,
        callId: request.callId,
      });
      return Promise.resolve(goneFallback);
    }
    if (abort?.mode === "resolve" && abort.signal.aborted) {
      return Promise.resolve(fallback);
    }
    return new Promise((resolve) => {
      const { callId } = request;
      let cancelTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (reply: OpenNoteWriteReply) => {
        cleanup();
        resolve(reply);
      };
      const onGone = () => {
        log.warn("openNoteEditor.windowGone", {
          kind: request.kind,
          mindId: request.mindId,
          callId,
        });
        finish(goneFallback);
      };
      const onTimeout = (ms: number) => {
        log.warn("openNoteEditor.timeout", {
          kind: request.kind,
          mindId: request.mindId,
          callId,
          timeoutMs: ms,
        });
        finish(fallback);
      };
      const timer = setTimeout(() => onTimeout(timeoutMs), timeoutMs);
      timer.unref?.();
      const onSignalAbort = () => {
        if (!abort) return;
        if (abort.mode === "resolve") {
          finish(fallback);
          return;
        }
        abort.onAbort();
        if (cancelTimer === undefined) {
          cancelTimer = setTimeout(() => onTimeout(abort.settleMs), abort.settleMs);
          cancelTimer.unref?.();
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        if (cancelTimer !== undefined) clearTimeout(cancelTimer);
        if (abort) abort.signal.removeEventListener("abort", onSignalAbort);
        pending.delete(callId);
        if (!window.isDestroyed()) window.off("closed", onGone);
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.off("render-process-gone", onGone);
        }
      };
      pending.set(callId, { window, resolve, cleanup });
      window.once("closed", onGone);
      window.webContents.once("render-process-gone", onGone);
      if (abort) abort.signal.addEventListener("abort", onSignalAbort, { once: true });
      try {
        window.webContents.send(FILES_CHANNELS.openNoteWriteRequest, request);
      } catch (error) {
        log.warn("openNoteEditor.sendFailed", {
          kind: request.kind,
          mindId: request.mindId,
          callId,
          error: errorMessage(error),
        });
        finish(window.isDestroyed() || window.webContents.isDestroyed() ? goneFallback : fallback);
        return;
      }
      if (abort?.mode === "cancel" && abort.signal.aborted) onSignalAbort();
    });
  };

  const sendCancel = (
    window: BrowserWindow,
    mindId: string,
    request: string,
    token: string,
    logEvent: "openNoteEditor.releaseFailed" | "openNoteEditor.cancelFailed",
  ) => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    try {
      window.webContents.send(FILES_CHANNELS.openNoteWriteRequest, {
        kind: "cancel",
        callId: randomUUID(),
        mindId,
        request,
        token,
      } satisfies OpenNoteWriteRequest);
    } catch (error) {
      log.warn(logEvent, {
        mindId,
        ...(request !== "" && { request }),
        error: errorMessage(error),
      });
    }
  };

  return {
    askWindow,
    releaseRemote: (window: BrowserWindow, mindId: string, token: string) =>
      sendCancel(window, mindId, "", token, "openNoteEditor.releaseFailed"),
    cancelRemote: (window: BrowserWindow, mindId: string, request: string, token: string) =>
      sendCancel(window, mindId, request, token, "openNoteEditor.cancelFailed"),
  };
}
