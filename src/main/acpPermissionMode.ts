/*
 * Adapted from stablyai/orca (commit c3c201f63604fa1ed98f3463bb3171efc0b93708),
 * licensed under the MIT License. See NOTICE in the repository root.
 */
/**
 * Conversation-mode permission decisions for ACP v1 Note conversations (#4049, ADR-0034).
 *
 * Mirrors Orca's `acp-structured-permission-handler.ts`, `acp-launch-permission-modes.ts` and
 * `acp-live-permission-mode.ts`: who answers `session/request_permission` is decided strictly by
 * the conversation's mode and the running program's confirmed live mode, never by inspecting the
 * request's tool name, call id, title or kind.
 */
import type { OwnAiEnd } from "../core/adapters";
import { object } from "./agentCommand";

export type AcpConversationPermission = "ask" | "acts";

export interface AcpPermissionModeConfig {
  /** Target ACP mode ids when IncarnaMind switches the program's session mode. */
  readonly values?: Readonly<Partial<Record<AcpConversationPermission, string>>>;
  /** Exact live mode values (or inspected modes) that confirm the program is in Acts mode. */
  readonly actsModes: ReadonlySet<string>;
  /** Plan-only mode ids that never auto-answer (`["plan"]` by default). */
  readonly planModes?: ReadonlySet<string>;
  /** True when ACP mode id names an agent (e.g. OpenCode `"build"`/`"plan"`) and `inspectMode` confirms Acts. */
  readonly inspectsActsMode?: boolean;
}

export interface AcpModeSelector {
  readonly modeConfigId: string | null;
  readonly hasModesState: boolean;
}

export type AcpPermissionDecision =
  | { readonly kind: "respond"; readonly response: Record<string, unknown> }
  | { readonly kind: "card" };

export interface AcpPermissionState {
  chosen(): AcpConversationPermission;
  liveMode(): string;
  isUnanswered(): boolean;
  beginPick(mode: string | undefined): number;
  confirmPick(mode: string | undefined, expectedVersion: number): void;
  rejectPick(expectedVersion: number): void;
  markUnanswered(): void;
  observeLiveMode(mode: string): void;
  observeInspectedMode(mode: string | null | undefined): void;
  isFullAccessConfirmed(): boolean;
}

export interface AcpModeRpcWriter {
  request(
    method: string,
    params: Record<string, unknown>,
    onReply: (message: Record<string, unknown>) => OwnAiEnd | undefined,
  ): number;
}

export interface AcpModeController {
  apply(mode: string, pickVersion: number, signal: AbortSignal): Promise<void>;
  startHearing(
    modes: { start?: string; hear(listener: (mode: string) => void): () => void } | undefined,
    signal: AbortSignal,
  ): void;
  stop(): void;
}

const DEFAULT_PLAN_MODES: ReadonlySet<string> = new Set(["plan"]);
const STANDARD_OPTION_KINDS: ReadonlySet<string> = new Set([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
const MODE_WRITE_TIMEOUT_MS = 10_000;
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Normalizes a conversation mode choice (`"auto"` -> `"acts"`, anything else -> `"ask"`). */
export function normalizeAcpConversationMode(mode: string | undefined): AcpConversationPermission {
  return mode === "auto" ? "acts" : "ask";
}

/** Reads whether the session advertises a `mode` config option id or legacy `modes` state. */
export function parseAcpModeSelector(result: Record<string, unknown>): AcpModeSelector {
  const options = Array.isArray(result.configOptions) ? result.configOptions.map(object) : [];
  const modeOption =
    options.find((option) => text(option.category) === "mode") ??
    options.find((option) => text(option.id) === "mode");
  const modeConfigId = modeOption ? text(modeOption.id) || "mode" : null;
  const modes = object(result.modes);
  const hasModesState =
    text(modes.currentModeId) !== "" ||
    (Array.isArray(modes.availableModes) && modes.availableModes.length > 0);
  return { modeConfigId, hasModesState };
}

/**
 * Tracks IncarnaMind's chosen conversation mode and the running ACP program's live confirmed mode
 * with monotonic pick versions and a fail-closed unanswered latch.
 */
export function createAcpPermissionState(
  config: AcpPermissionModeConfig | undefined,
  initialMode: string | undefined,
): AcpPermissionState {
  const planModes = config?.planModes ?? DEFAULT_PLAN_MODES;
  let chosen: AcpConversationPermission = "ask";
  let latestPick: AcpConversationPermission = normalizeAcpConversationMode(initialMode);
  let pickVersion = initialMode !== undefined ? 1 : 0;
  let liveMode = "";
  let inspectedMode: string | null | undefined;
  let unanswered = false;

  const isLiveActsConfirmed = (): boolean => {
    if (!config || liveMode === "" || planModes.has(liveMode)) return false;
    if (config.inspectsActsMode) {
      return (
        typeof inspectedMode === "string" &&
        inspectedMode !== "" &&
        config.actsModes.has(inspectedMode)
      );
    }
    return config.actsModes.has(liveMode);
  };

  return {
    chosen: () => chosen,
    liveMode: () => liveMode,
    isUnanswered: () => unanswered,
    beginPick(mode) {
      pickVersion += 1;
      const normalized = normalizeAcpConversationMode(mode);
      latestPick = normalized;
      if (normalized !== "acts" && chosen === "acts") chosen = "ask";
      return pickVersion;
    },
    confirmPick(mode, expectedVersion) {
      const normalized = normalizeAcpConversationMode(mode);
      const superseded = expectedVersion !== pickVersion;
      if (superseded || (normalized === "acts" && latestPick !== "acts")) {
        if (chosen === "acts") chosen = "ask";
        return;
      }
      if (normalized === "acts" && unanswered) {
        chosen = "ask";
        return;
      }
      chosen = normalized;
    },
    rejectPick(expectedVersion) {
      if (expectedVersion === pickVersion && chosen === "acts") chosen = "ask";
    },
    markUnanswered() {
      unanswered = true;
      if (chosen === "acts") chosen = "ask";
    },
    observeLiveMode(mode) {
      if (mode !== "") liveMode = mode;
    },
    observeInspectedMode(mode) {
      inspectedMode = mode;
    },
    isFullAccessConfirmed: () => chosen === "acts" && !unanswered && isLiveActsConfirmed(),
  };
}

/**
 * Decides how IncarnaMind answers an incoming ACP `session/request_permission`:
 * 1. Nobody can answer (Stop, steer, teardown, loading, not ready, wrong session) -> `cancelled`.
 * 2. Confirmed Acts mode (IncarnaMind state and live program mode agree, not plan) -> `allow_once`.
 * 3. Otherwise (Asks first, disagreeing state, plan mode, or non-standard options) -> User card.
 */
export function decideAcpPermission(input: {
  canAnswer: boolean;
  state: AcpPermissionState;
  params: Record<string, unknown>;
}): AcpPermissionDecision {
  if (!input.canAnswer) {
    return { kind: "respond", response: { outcome: { outcome: "cancelled" } } };
  }
  if (input.state.isFullAccessConfirmed()) {
    const options = Array.isArray(input.params.options) ? input.params.options.map(object) : [];
    const allStandard =
      options.length > 0 && options.every((each) => STANDARD_OPTION_KINDS.has(text(each.kind)));
    const allow = allStandard
      ? options.find((each) => each.kind === "allow_once" && text(each.optionId) !== "")
      : undefined;
    if (allow) {
      return {
        kind: "respond",
        response: { outcome: { outcome: "selected", optionId: text(allow.optionId) } },
      };
    }
  }
  return { kind: "card" };
}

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
  onModeChanged?(nextMode: string): void;
  onModeRefused?(mode: string, reason: string): void;
}): Promise<void> {
  const { rpc, sessionId, selector, config, state, mode, pickVersion, signal } = options;
  if (signal.aborted) return Promise.resolve();
  const target = config?.values?.[normalizeAcpConversationMode(mode)];
  if (target === undefined || state.liveMode() === target) {
    state.confirmPick(mode, pickVersion);
    return Promise.resolve();
  }
  const req = acpModeWriteRequest(sessionId, selector, target);
  if (!req) {
    state.confirmPick(mode, pickVersion);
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
  onModeChanged?(sessionId: string, nextMode: string, signal: AbortSignal): void;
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
        onModeChanged: (nextMode) => options.onModeChanged?.(sessionId, nextMode, signal),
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
