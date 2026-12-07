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

function writeModeOnce(options: {
  rpc: AcpModeRpcWriter;
  sessionId: string;
  selector: AcpModeSelector;
  config: AcpPermissionModeConfig | undefined;
  state: AcpPermissionState;
  mode: string;
  pickVersion: number;
  signal: AbortSignal;
  extractMode(result: Record<string, unknown>): string;
  waitInspection?(signal: AbortSignal): Promise<void>;
  onModeChanged?(nextMode: string): void;
  onModeConfirmed?(canonicalMode: "default" | "auto"): void;
  onModeRefused?(mode: string, reason: string): void;
}): Promise<void> {
  const { rpc, sessionId, selector, config, state, mode, pickVersion, signal } = options;
  if (signal.aborted) return Promise.resolve();
  const normalized = normalizeAcpConversationMode(mode);
  const canonical = normalized === "acts" ? "auto" : "default";
  const target = config?.values?.[normalized];
  if (target === undefined) {
    if (normalized === "acts") {
      if (config?.inspectsActsMode) {
        return Promise.resolve(options.waitInspection?.(signal)).then(() => {
          if (signal.aborted) return;
          if (state.isLiveActsConfirmed()) {
            state.confirmPick(mode, pickVersion);
            options.onModeConfirmed?.("auto");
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
    state.confirmPick(mode, pickVersion);
    options.onModeConfirmed?.("default");
    return Promise.resolve();
  }
  if (state.liveMode() === target) {
    state.confirmPick(mode, pickVersion);
    options.onModeConfirmed?.(canonical);
    return Promise.resolve();
  }
  const req = acpModeWriteRequest(sessionId, selector, target);
  if (!req) {
    if (normalized === "acts") {
      state.rejectPick(pickVersion);
      options.onModeRefused?.("auto", "other");
    } else {
      state.confirmPick(mode, pickVersion);
      options.onModeConfirmed?.("default");
    }
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => {
      state.markUnanswered();
      finish();
    };
    const timer = setTimeout(() => {
      state.markUnanswered();
      options.onModeRefused?.(mode, "other");
      finish();
    }, MODE_WRITE_TIMEOUT_MS);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
    rpc.request(req.method, req.params, (reply) => {
      if (done) return undefined;
      if (reply.error !== undefined) {
        state.rejectPick(pickVersion);
        options.onModeRefused?.(mode, "other");
        finish();
        return undefined;
      }
      const result = object(reply.result);
      const explicit = options.extractMode(result);
      const confirmed =
        explicit !== ""
          ? explicit === target
          : req.method === "session/set_mode" && !Array.isArray(result.configOptions);
      if (!confirmed) {
        state.markUnanswered();
        options.onModeRefused?.(mode, "other");
        finish();
        return undefined;
      }
      state.observeLiveMode(target);
      options.onModeChanged?.(target);
      state.confirmPick(mode, pickVersion);
      options.onModeConfirmed?.(canonical);
      finish();
      return undefined;
    });
  });
}

/** Serializes startup and mid-turn conversation-mode switches on an open ACP session. */
export function createAcpModeController(options: {
  getRpc(): AcpModeRpcWriter | null;
  getSessionId(): string | null;
  getSelector(): AcpModeSelector;
  config: AcpPermissionModeConfig | undefined;
  state: AcpPermissionState;
  extractMode(result: Record<string, unknown>): string;
  waitInspection?(signal: AbortSignal): Promise<void>;
  onModeChanged?(sessionId: string, nextMode: string, signal: AbortSignal): void;
  onModeConfirmed?(canonicalMode: "default" | "auto"): void;
  onModeRefused?(mode: string, reason: string): void;
}): AcpModeController {
  let writeChain: Promise<void> = Promise.resolve();
  let stopHearing: (() => void) | null = null;

  const apply = (mode: string, pickVersion: number, signal: AbortSignal): Promise<void> => {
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
        pickVersion,
        signal,
        extractMode: options.extractMode,
        ...(options.waitInspection && { waitInspection: options.waitInspection }),
        onModeChanged: (nextMode) => options.onModeChanged?.(sessionId, nextMode, signal),
        ...(options.onModeConfirmed && { onModeConfirmed: options.onModeConfirmed }),
        ...(options.onModeRefused && { onModeRefused: options.onModeRefused }),
      });
    });
    writeChain = task.catch(() => undefined);
    return task;
  };

  return {
    apply,
    startHearing(modes, signal) {
      if (stopHearing !== null || !modes) return;
      stopHearing = modes.hear((nextMode) => {
        const ver = options.state.beginPick(nextMode);
        void apply(nextMode, ver, signal);
      });
    },
    stop() {
      stopHearing?.();
      stopHearing = null;
    },
  };
}
