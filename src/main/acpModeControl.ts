/**
 * Serialized ACP session mode-write controller for startup and mid-turn switches (#4049).
 */
import type { AcpModeSelector } from "./acpConfig";
import {
  type AcpModeController,
  type AcpModeRpcWriter,
  type AcpPermissionModeConfig,
  type AcpPermissionState,
  normalizeAcpConversationMode,
} from "./acpPermissionMode";
import { object } from "./agentCommand";

const MODE_WRITE_TIMEOUT_MS = 10_000;

function acpModeWriteRequest(
  sessionId: string,
  selector: AcpModeSelector,
  value: string,
): {
  method: "session/set_config_option" | "session/set_mode";
  params: Record<string, unknown>;
} | null {
  if (selector.modeConfigId !== null) {
    return {
      method: "session/set_config_option",
      params: { sessionId, configId: selector.modeConfigId, value },
    };
  }
  if (selector.hasModesState) {
    return { method: "session/set_mode", params: { sessionId, modeId: value } };
  }
  return null;
}

interface ModeWriteOutcome {
  status: "confirmed" | "rejected" | "unanswered";
  explicit: string;
}

function sendModeWrite(options: {
  rpc: AcpModeRpcWriter;
  sessionId: string;
  selector: AcpModeSelector;
  target: string;
  signal: AbortSignal;
  extractMode(result: Record<string, unknown>): string;
}): Promise<ModeWriteOutcome> {
  const { rpc, sessionId, selector, target, signal } = options;
  const req = acpModeWriteRequest(sessionId, selector, target);
  if (!req) return Promise.resolve({ status: "rejected", explicit: "" });
  return new Promise<ModeWriteOutcome>((resolve) => {
    let done = false;
    const finish = (status: ModeWriteOutcome["status"], explicit = "") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve({ status, explicit });
    };
    const onAbort = () => finish("unanswered");
    const timer = setTimeout(() => finish("unanswered"), MODE_WRITE_TIMEOUT_MS);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
    rpc.request(req.method, req.params, (reply) => {
      if (done) return undefined;
      if (reply.error !== undefined) {
        finish("rejected");
        return undefined;
      }
      const result = object(reply.result);
      const explicit = options.extractMode(result);
      const confirmed =
        explicit !== ""
          ? explicit === target
          : req.method === "session/set_mode" && !Array.isArray(result.configOptions);
      finish(confirmed ? "confirmed" : "unanswered", explicit);
      return undefined;
    });
  });
}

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
    if (normalized === "acts") {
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
  return sendModeWrite({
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
  config: AcpPermissionModeConfig | undefined;
  state: AcpPermissionState;
  extractMode(result: Record<string, unknown>): string;
  reportOwnMode?(live: string): string | null;
  waitInspection?(signal: AbortSignal): Promise<void>;
  onModeWriteStart?(sessionId: string): void;
  onModeChanged?(sessionId: string, nextMode: string, signal: AbortSignal): void;
  onModeConfirmed?(confirmedMode: string): void;
  onModeRefused?(mode: string, reason: string): void;
}): AcpModeController {
  let writeChain: Promise<void> = Promise.resolve();
  let stopHearing: (() => void) | null = null;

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
        ...(options.onModeWriteStart && {
          onModeWriteStart: () => options.onModeWriteStart?.(sessionId),
        }),
        onModeChanged: (nextMode) => options.onModeChanged?.(sessionId, nextMode, signal),
        ...(options.onModeConfirmed && { onModeConfirmed: options.onModeConfirmed }),
        ...(options.onModeRefused && { onModeRefused: options.onModeRefused }),
      });
    });
    writeChain = task.catch(() => undefined);
    return task;
  };

  const restoreOwnMode = (ownMode: string, signal: AbortSignal): Promise<boolean> => {
    const task = writeChain.then(async (): Promise<boolean> => {
      if (signal.aborted || ownMode === "") return false;
      if (options.state.liveMode() === ownMode) return true;
      const rpc = options.getRpc();
      const sessionId = options.getSessionId();
      if (!rpc || sessionId === null) return false;
      const liveVersionBeforeWrite = options.state.liveModeVersion();
      const result = await sendModeWrite({
        rpc,
        sessionId,
        selector: options.getSelector(),
        target: ownMode,
        signal,
        extractMode: options.extractMode,
      });
      if (result.status !== "confirmed") return false;
      if (result.explicit !== "" || options.state.liveModeVersion() === liveVersionBeforeWrite) {
        options.state.observeLiveMode(result.explicit || ownMode);
        options.onModeChanged?.(sessionId, result.explicit || ownMode, signal);
        return true;
      }
      return false;
    });
    writeChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  };

  return {
    apply,
    restoreOwnMode,
    startHearing(modes, signal) {
      if (stopHearing !== null || !modes) return;
      stopHearing = modes.hear((nextMode, restore = false) => {
        const ver = options.state.beginPick(restore ? undefined : nextMode);
        void apply(nextMode, ver, signal, restore);
      });
    },
    stop() {
      stopHearing?.();
      stopHearing = null;
    },
  };
}
