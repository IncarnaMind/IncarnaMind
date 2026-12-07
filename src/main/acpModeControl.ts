/**
 * Serialized ACP session mode-write controller for startup and mid-turn switches (#4049).
 */
import type { OwnAiEnd } from "../core/adapters";
import type { AcpModeSelector } from "./acpConfig";
import {
  type AcpModeController,
  type AcpModeRpcWriter,
  type AcpPermissionModeConfig,
  type AcpPermissionState,
  acpAnswersRequests,
  acpModeWriteRequest,
  normalizeAcpConversationMode,
  sendAcpModeWrite,
} from "./acpPermissionMode";

const RESTORE_ON_END_MS = 1_500;

function writeModeOnce(options: {
  rpc: AcpModeRpcWriter;
  sessionId: string;
  selector: AcpModeSelector;
  config: AcpPermissionModeConfig | undefined;
  state: AcpPermissionState;
  mode: string;
  restore?: boolean;
  ownMode: string;
  pickVersion: number;
  signal: AbortSignal;
  extractMode(result: Record<string, unknown>): string;
  reportOwnMode?(live: string): string | null;
  waitInspection?(signal: AbortSignal): Promise<void>;
  onModeWriteStart?(): void;
  onModeRestored?(): void;
  onModeChanged?(nextMode: string): void;
  onModeConfirmed?(confirmedMode: string): void;
  onModeRefused?(mode: string, reason: string): void;
}): Promise<void> {
  const { rpc, sessionId, selector, config, state, mode, ownMode, pickVersion, signal } = options;
  if (signal.aborted) return Promise.resolve();
  const restoringOwn =
    Boolean(options.restore) ||
    (mode !== "default" && mode !== "auto" && ownMode !== "" && mode === ownMode);
  const normalized = restoringOwn ? "ask" : normalizeAcpConversationMode(mode);
  const reported = restoringOwn
    ? (options.reportOwnMode?.(ownMode) ?? (ownMode || "default"))
    : normalized === "acts"
      ? "auto"
      : "default";
  const target = restoringOwn ? ownMode || config?.values?.ask : config?.values?.[normalized];

  const finishConfirm = () => {
    const outcome = state.confirmPick(restoringOwn ? undefined : mode, pickVersion);
    if (outcome === "superseded") return;
    if (outcome === "latched" || (normalized === "acts" && !state.isFullAccessConfirmed())) {
      options.onModeRefused?.("auto", "other");
      return;
    }
    options.onModeConfirmed?.(reported);
  };

  if (normalized === "acts" && state.isUnanswered()) {
    state.rejectPick(pickVersion);
    options.onModeRefused?.("auto", "other");
    return Promise.resolve();
  }

  if (target === undefined) {
    if (normalized === "acts" && !acpAnswersRequests(config)) {
      if (config?.inspectsActsMode) {
        return Promise.resolve(options.waitInspection?.(signal)).then(() => {
          if (signal.aborted) return;
          if (state.isLiveActsConfirmed()) {
            finishConfirm();
          } else {
            state.rejectPick(pickVersion);
            options.onModeRefused?.("auto", "auto_mode_settings");
          }
        });
      }
      state.rejectPick(pickVersion);
      options.onModeRefused?.("auto", "other");
      return Promise.resolve();
    }
    finishConfirm();
    return Promise.resolve();
  }
  if (state.liveMode() === target) {
    finishConfirm();
    return Promise.resolve();
  }
  if (!acpModeWriteRequest(sessionId, selector, target)) {
    if (normalized === "acts") {
      state.rejectPick(pickVersion);
      options.onModeRefused?.("auto", "other");
    } else {
      finishConfirm();
    }
    return Promise.resolve();
  }
  options.onModeWriteStart?.();
  const liveVersionBeforeWrite = state.liveModeVersion();
  return sendAcpModeWrite({
    rpc,
    sessionId,
    selector,
    target,
    signal,
    extractMode: options.extractMode,
  }).then((result) => {
    if (result.status === "confirmed") {
      // A legacy empty `session/set_mode` reply must not overwrite a newer live mode update (e.g. `plan`).
      if (result.explicit !== "" || state.liveModeVersion() === liveVersionBeforeWrite) {
        state.observeLiveMode(result.explicit || target);
        options.onModeChanged?.(result.explicit || target);
        if (restoringOwn && state.liveMode() === ownMode) options.onModeRestored?.();
      }
      finishConfirm();
      return;
    }
    if (result.status === "rejected") {
      state.rejectPick(pickVersion);
      options.onModeRefused?.(restoringOwn ? mode || reported : mode, "other");
      return;
    }
    state.markUnanswered();
    if (!signal.aborted) options.onModeRefused?.(restoringOwn ? mode || reported : mode, "other");
  });
}

/** Serializes startup and mid-turn conversation-mode switches on an open ACP session. */
export function createAcpModeController(options: {
  getRpc(): AcpModeRpcWriter | null;
  getSessionId(): string | null;
  getSelector(): AcpModeSelector;
  getOwnMode?(): string;
  childGone?: AbortSignal;
  config: AcpPermissionModeConfig | undefined;
  state: AcpPermissionState;
  extractMode(result: Record<string, unknown>): string;
  reportOwnMode?(live: string): string | null;
  waitInspection?(signal: AbortSignal): Promise<void>;
  onModeWriteStart?(sessionId: string): void;
  onModeChanged?(
    sessionId: string,
    nextMode: string,
    signal: AbortSignal,
    teardown?: boolean,
  ): void;
  onModeConfirmed?(confirmedMode: string): void;
  onModeRefused?(mode: string, reason: string): void;
}): AcpModeController {
  let writeChain: Promise<void> = Promise.resolve();
  let stopHearing: (() => void) | null = null;
  let modeWritten = false;
  let restoringOnEnd = false;
  let endValue: OwnAiEnd | null = null;
  let endFallback: (() => void) | null = null;
  const noop = () => undefined;
  const unhear = () => {
    stopHearing?.();
    stopHearing = null;
  };

  const apply = (
    mode: string,
    pickVersion: number,
    signal: AbortSignal,
    restore?: boolean,
  ): Promise<void> => {
    const task = writeChain.then(() => {
      const rpc = options.getRpc();
      const sessionId = options.getSessionId();
      if (!rpc || sessionId === null) return;
      return writeModeOnce({
        rpc,
        sessionId,
        selector: options.getSelector(),
        config: options.config,
        state: options.state,
        mode,
        ...(restore !== undefined && { restore }),
        ownMode: options.getOwnMode?.() ?? "",
        pickVersion,
        signal,
        extractMode: options.extractMode,
        ...(options.reportOwnMode && { reportOwnMode: options.reportOwnMode }),
        ...(options.waitInspection && { waitInspection: options.waitInspection }),
        onModeWriteStart: () => {
          modeWritten = true;
          options.onModeWriteStart?.(sessionId);
        },
        onModeRestored: () => {
          modeWritten = false;
        },
        onModeChanged: (nextMode) => options.onModeChanged?.(sessionId, nextMode, signal),
        ...(options.onModeConfirmed && { onModeConfirmed: options.onModeConfirmed }),
        ...(options.onModeRefused && { onModeRefused: options.onModeRefused }),
      });
    });
    writeChain = task.catch(() => undefined);
    return task;
  };

  const sendRestore = async (
    ownMode: string,
    signal: AbortSignal,
    teardown: boolean,
    onDoneReply?: () => OwnAiEnd | undefined,
  ): Promise<boolean> => {
    if (signal.aborted || ownMode === "") return false;
    const rpc = options.getRpc();
    const sessionId = options.getSessionId();
    if (!rpc || sessionId === null) return false;
    const liveVersionBeforeWrite = options.state.liveModeVersion();
    let updated = false;
    await sendAcpModeWrite({
      rpc,
      sessionId,
      selector: options.getSelector(),
      target: ownMode,
      signal,
      extractMode: options.extractMode,
      onReply: (result) => {
        if (
          result.status === "confirmed" &&
          (result.explicit !== "" || options.state.liveModeVersion() === liveVersionBeforeWrite)
        ) {
          const next = result.explicit || ownMode;
          options.state.observeLiveMode(next);
          options.onModeChanged?.(sessionId, next, signal, teardown);
          updated = true;
        }
        return onDoneReply?.();
      },
    });
    return updated;
  };

  const restoreOwnMode = (ownMode: string, signal: AbortSignal): Promise<boolean> => {
    const task = writeChain.then(() =>
      ownMode !== "" && options.state.liveMode() === ownMode
        ? true
        : sendRestore(ownMode, signal, false),
    );
    writeChain = task.then(noop, noop);
    return task;
  };

  const restoreOnEnd = (end: OwnAiEnd | null, onFallback: () => void): OwnAiEnd | undefined => {
    if (restoringOnEnd) {
      if (end === null) {
        const prev = endFallback;
        endFallback = () => {
          prev?.();
          onFallback();
        };
      }
      return undefined;
    }
    const ownMode = options.getOwnMode?.() ?? "";
    const rpc = options.getRpc();
    const sessionId = options.getSessionId();
    const gone = options.childGone;
    if (
      !modeWritten ||
      ownMode === "" ||
      !rpc ||
      sessionId === null ||
      gone?.aborted ||
      !acpModeWriteRequest(sessionId, options.getSelector(), ownMode)
    ) {
      if (end !== null) return end;
      onFallback();
      return undefined;
    }
    restoringOnEnd = true;
    modeWritten = false;
    endValue = end;
    endFallback = onFallback;
    unhear();
    const timeout = AbortSignal.timeout(RESTORE_ON_END_MS);
    const restoreSignal = gone ? AbortSignal.any([timeout, gone]) : timeout;
    let deliveredSync = false;
    const task = writeChain.then(() =>
      sendRestore(ownMode, restoreSignal, true, () => {
        if (endValue === null) return undefined;
        deliveredSync = true;
        return endValue;
      }),
    );
    writeChain = task.then(noop, noop).finally(() => {
      if (!deliveredSync) endFallback?.();
    });
    return undefined;
  };

  return {
    apply,
    restoreOwnMode,
    restoreOnEnd,
    pendingEnd: () => endValue,
    isRestoringOnEnd: () => restoringOnEnd,
    startHearing(modes, signal) {
      if (stopHearing !== null || !modes) return;
      stopHearing = modes.hear((nextMode, restore = false) => {
        const ver = options.state.beginPick(restore ? undefined : nextMode);
        void apply(nextMode, ver, signal, restore);
      });
    },
    stop: unhear,
  };
}
