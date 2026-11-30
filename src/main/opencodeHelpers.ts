/**
 * Tracks OpenCode v2.4.2 background helpers (`subagent`) and background shells (`shell`) across
 * an ACP conversation run, plus the post-`end_turn` settle timer (#3976).
 */
import { object } from "./agentCommand";

export const OPENCODE_SETTLE_MS = 10_000;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export type OpenCodeEndTurnAction = "done" | "background" | "settle";

export interface OpenCodeHelpersOptions {
  settleMs?: number;
  canSettle: () => boolean;
  onSettle: () => void;
}

export interface OpenCodeHelpers {
  markChildUpdatesSupported(): void;
  startRequest(): void;
  onToolCompleted(toolCall: Record<string, unknown>): "helper" | "shell" | null;
  onParentToolCompleted(): void;
  onChildStatus(childSessionId: string, status: string): "opened" | "closed" | null;
  onEndTurn(): OpenCodeEndTurnAction;
  onParentEvent(messageId?: string): boolean;
  onParentReply(): void;
  onAskDenied(): void;
  armSettle(): void;
  cancelSettle(): void;
  dispose(): void;
  open(): number;
  hasOpenHelper(): boolean;
  hasOpenShell(): boolean;
  startedThisRequest(): boolean;
  isLive(): boolean;
  isQuietWaiting(): boolean;
  waitedOnBackground(): boolean;
  repliedAfterBackground(): boolean;
}

export function createOpenCodeHelpers(options: OpenCodeHelpersOptions): OpenCodeHelpers {
  const settleMs = options.settleMs ?? OPENCODE_SETTLE_MS;
  const openHelpers = new Set<string>();
  const closedHelpers = new Set<string>();
  const openShells = new Set<string>();
  let startedThisRequest = false;
  let waiting = false;
  let waitedOnBackground = false;
  let repliedAfterBackground = false;
  let awaitingModel = false;
  let childUpdatesSupported = false;
  let helperClosedSinceWake = false;
  let parentAwake = false;
  let lastParentMessageId = "";
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const open = () => openHelpers.size + openShells.size;

  const cancelSettle = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const armSettle = () => {
    cancelSettle();
    if (!waiting || open() > 0 || awaitingModel || !options.canSettle()) return;
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (waiting && open() === 0 && !awaitingModel && options.canSettle()) options.onSettle();
    }, settleMs);
    settleTimer.unref?.();
  };

  return {
    markChildUpdatesSupported() {
      childUpdatesSupported = true;
    },
    startRequest() {
      cancelSettle();
      startedThisRequest = false;
      waiting = false;
      waitedOnBackground = false;
      repliedAfterBackground = false;
      awaitingModel = false;
      helperClosedSinceWake = false;
      parentAwake = false;
      lastParentMessageId = "";
    },
    onToolCompleted(toolCall) {
      const metadata = object(object(toolCall.rawOutput).metadata);
      if (text(metadata.status) !== "running") return null;
      const childId = text(metadata.sessionID);
      if (childId !== "") {
        startedThisRequest = true;
        if (!closedHelpers.has(childId)) {
          openHelpers.add(childId);
          repliedAfterBackground = false;
          if (waiting) waitedOnBackground = true;
          cancelSettle();
        }
        return "helper";
      }
      const shellId = text(metadata.shellID);
      if (shellId !== "") {
        startedThisRequest = true;
        openShells.add(shellId);
        repliedAfterBackground = false;
        if (waiting) waitedOnBackground = true;
        cancelSettle();
        return "shell";
      }
      return null;
    },
    onParentToolCompleted() {
      if (!waiting) return;
      awaitingModel = true;
      cancelSettle();
    },
    onChildStatus(childSessionId, status) {
      if (childSessionId === "") return null;
      childUpdatesSupported = true;
      if (status === "created" || status === "running") {
        startedThisRequest = true;
        closedHelpers.delete(childSessionId);
        const wasOpen = openHelpers.has(childSessionId);
        openHelpers.add(childSessionId);
        repliedAfterBackground = false;
        awaitingModel = false;
        if (waiting) waitedOnBackground = true;
        cancelSettle();
        return wasOpen ? null : "opened";
      }
      if (status === "completed" || status === "failed" || status === "interrupted") {
        openHelpers.delete(childSessionId);
        closedHelpers.add(childSessionId);
        helperClosedSinceWake = true;
        parentAwake = false;
        // `completed`/`failed` injects `<background-result>` and wakes the parent (wait stallMs);
        // `interrupted` never wakes the parent, so settle promptly.
        if (status === "interrupted" && !awaitingModel) {
          awaitingModel = false;
          if (waiting && open() === 0) armSettle();
        } else {
          awaitingModel = true;
          cancelSettle();
        }
        return "closed";
      }
      return null;
    },
    onEndTurn() {
      if (!startedThisRequest && open() === 0) return "done";
      waiting = true;
      parentAwake = false;
      lastParentMessageId = "";
      if (open() > 0) {
        waitedOnBackground = true;
        repliedAfterBackground = false;
        awaitingModel = false;
        cancelSettle();
        return "background";
      }
      awaitingModel = false;
      armSettle();
      return "settle";
    },
    onParentEvent(messageId = "") {
      if (!waiting) return false;
      let newWake = false;
      if (
        !parentAwake ||
        (messageId !== "" && lastParentMessageId !== "" && messageId !== lastParentMessageId)
      ) {
        newWake = true;
        parentAwake = true;
        if (helperClosedSinceWake) {
          helperClosedSinceWake = false;
        } else if (openShells.size > 0) {
          const [first] = openShells;
          if (first !== undefined) openShells.delete(first);
        } else if (!childUpdatesSupported && openHelpers.size > 0) {
          const [first] = openHelpers;
          if (first !== undefined) {
            openHelpers.delete(first);
            closedHelpers.add(first);
          }
        }
      }
      if (messageId !== "") lastParentMessageId = messageId;
      awaitingModel = true;
      cancelSettle();
      return newWake;
    },
    onParentReply() {
      if (!waiting) return;
      awaitingModel = false;
      if (open() > 0) return;
      repliedAfterBackground = true;
      armSettle();
    },
    onAskDenied() {
      if (!waiting || open() > 0) return;
      awaitingModel = false;
      armSettle();
    },
    armSettle,
    cancelSettle,
    dispose: cancelSettle,
    open,
    hasOpenHelper: () => openHelpers.size > 0,
    hasOpenShell: () => openShells.size > 0,
    startedThisRequest: () => startedThisRequest,
    isLive: () => waiting,
    isQuietWaiting: () => waiting && open() === 0 && awaitingModel,
    waitedOnBackground: () => waitedOnBackground,
    repliedAfterBackground: () => repliedAfterBackground,
  };
}
