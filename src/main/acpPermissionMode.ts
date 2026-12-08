/*
 * Adapted from stablyai/orca (commits c3c201f63604fa1ed98f3463bb3171efc0b93708 and
 * 3a2e4b5f11b61e9a4b871b7d1f3d4f5f21b9a0b4), licensed under the MIT License. See NOTICE in the
 * repository root.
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
import { type AcpModeOptionTarget, type AcpModeSelector, parseAcpModeSelector } from "./acpConfig";
import { object } from "./agentCommand";

export type { AcpModeSelector };
export { parseAcpModeSelector };

export type AcpConversationPermission = "ask" | "acts";

export interface AcpPermissionModeConfig {
  /** Target ACP mode ids when IncarnaMind switches the program's session mode. */
  readonly values?: Readonly<Partial<Record<AcpConversationPermission, string>>>;
  /** Exact live mode values (or inspected modes) that confirm the program is in Acts mode. */
  readonly actsModes: ReadonlySet<string>;
  /** Plan-only mode ids that never auto-answer (`["plan"]` by default). */
  readonly planModes?: ReadonlySet<string>;
  /** Dedicated ACP permission selector (e.g. Copilot `permissions` / `allow_all`), separate from `mode`. */
  readonly selector?: AcpModeOptionTarget;
  /** True when ACP mode id names an agent (e.g. OpenCode `"build"`/`"plan"`) and `inspectMode` confirms Acts. */
  readonly inspectsActsMode?: boolean;
  /**
   * True when the program has no confirmable full-access session mode (e.g. Antigravity, custom
   * ACP) and IncarnaMind answers `allow_once` itself in Acts mode (mirrors Orca's
   * `fullAccessAnswersRequests`). Explicit opt-in: false when absent.
   */
  readonly answersRequestsInActs?: boolean;
  /** True when Acts mode is enabled by a launch flag (e.g. Antigravity), so switching back mid-run takes effect on the next request. */
  readonly actsUsesLaunchFlag?: boolean;
}

/** Whether IncarnaMind answers permission requests itself in Acts mode (explicit opt-in). */
export function acpAnswersRequests(config: AcpPermissionModeConfig | undefined): boolean {
  return config?.answersRequestsInActs === true;
}

export type AcpPermissionDecision =
  | { readonly kind: "respond"; readonly response: Record<string, unknown> }
  | { readonly kind: "card" };

export type AcpConfirmPickResult = "confirmed" | "superseded" | "latched";

export interface AcpPermissionState {
  chosen(): AcpConversationPermission;
  liveMode(): string;
  liveModeVersion(): number;
  isUnanswered(): boolean;
  beginPick(mode: string | undefined): number;
  confirmPick(mode: string | undefined, expectedVersion: number): AcpConfirmPickResult;
  rejectPick(expectedVersion: number): void;
  markUnanswered(): void;
  observeLiveMode(mode: string): void;
  observeInteractionMode(mode: string): void;
  observeInspectedMode(forMode: string, allowsActs: boolean): void;
  isLiveActsConfirmed(): boolean;
  isFullAccessConfirmed(): boolean;
  /** False once a launch-flagged Acts process stops holding confirmed full access (never sends another prompt). */
  canSendPromptWithLaunchFlag(): boolean;
}

export interface AcpModeRpcWriter {
  request(
    method: string,
    params: Record<string, unknown>,
    onReply: (message: Record<string, unknown>) => OwnAiEnd | undefined,
  ): number;
}

export interface AcpModeController {
  apply(mode: string, pickVersion: number, signal: AbortSignal, restore?: boolean): Promise<void>;
  restoreOwnMode(ownMode: string, signal: AbortSignal): Promise<boolean>;
  restoreOnEnd(end: OwnAiEnd | null, onFallback: () => void): OwnAiEnd | undefined;
  pendingEnd(): OwnAiEnd | null;
  isRestoringOnEnd(): boolean;
  startHearing(
    modes:
      | { start?: string; hear(listener: (mode: string, restore?: boolean) => void): () => void }
      | undefined,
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
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Normalizes a conversation mode choice (`"auto"` -> `"acts"`, anything else -> `"ask"`). */
export function normalizeAcpConversationMode(mode: string | undefined): AcpConversationPermission {
  return mode === "auto" ? "acts" : "ask";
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
  const launchedWithActsFlag =
    config?.actsUsesLaunchFlag === true && normalizeAcpConversationMode(initialMode) === "acts";
  let actsFlagRetired = false;
  let chosen: AcpConversationPermission = "ask";
  let latestPick: AcpConversationPermission = normalizeAcpConversationMode(initialMode);
  let pickVersion = initialMode !== undefined ? 1 : 0;
  let liveMode = "";
  let liveModeVersion = 0;
  let inPlanMode = false;
  let inspectedForMode: string | null = null;
  let inspectedAllowsActs = false;
  let unanswered = false;

  const isLiveActsConfirmed = (): boolean => {
    if (!config || inPlanMode || liveMode === "" || planModes.has(liveMode)) return false;
    if (config.inspectsActsMode) {
      return inspectedForMode === liveMode && inspectedAllowsActs;
    }
    return config.actsModes.has(liveMode);
  };
  const isFullAccessConfirmed = (): boolean => {
    if (chosen !== "acts" || unanswered || inPlanMode || planModes.has(liveMode)) return false;
    return acpAnswersRequests(config) ? true : isLiveActsConfirmed();
  };

  return {
    chosen: () => chosen,
    liveMode: () => liveMode,
    liveModeVersion: () => liveModeVersion,
    isUnanswered: () => unanswered,
    beginPick(mode) {
      pickVersion += 1;
      latestPick = normalizeAcpConversationMode(mode);
      if (launchedWithActsFlag && latestPick !== "acts") actsFlagRetired = true;
      // Never auto-answer while a new mode write (including re-selecting Acts) has no reply yet.
      chosen = "ask";
      return pickVersion;
    },
    confirmPick(mode, expectedVersion) {
      const normalized = normalizeAcpConversationMode(mode);
      const superseded = expectedVersion !== pickVersion;
      if (superseded || (normalized === "acts" && latestPick !== "acts")) {
        if (chosen === "acts") chosen = "ask";
        return "superseded";
      }
      if (normalized === "acts" && unanswered) {
        chosen = "ask";
        return "latched";
      }
      chosen = normalized;
      return "confirmed";
    },
    rejectPick(expectedVersion) {
      if (expectedVersion === pickVersion) {
        if (chosen === "acts") chosen = "ask";
        if (launchedWithActsFlag) actsFlagRetired = true;
      }
    },
    markUnanswered() {
      unanswered = true;
      if (chosen === "acts") chosen = "ask";
      if (launchedWithActsFlag) actsFlagRetired = true;
    },
    observeLiveMode(mode) {
      if (mode === "") return;
      liveModeVersion += 1;
      if (mode !== liveMode) {
        liveMode = mode;
        inspectedForMode = null;
        inspectedAllowsActs = false;
      }
      if (!config?.selector) inPlanMode = planModes.has(mode);
      if (launchedWithActsFlag && planModes.has(mode)) actsFlagRetired = true;
    },
    observeInteractionMode(mode) {
      if (mode !== "") {
        inPlanMode = planModes.has(mode);
        if (launchedWithActsFlag && inPlanMode) actsFlagRetired = true;
      }
    },
    observeInspectedMode(forMode, allowsActs) {
      if (forMode === "" || forMode !== liveMode) return;
      inspectedForMode = forMode;
      inspectedAllowsActs = allowsActs;
    },
    isLiveActsConfirmed,
    isFullAccessConfirmed,
    canSendPromptWithLaunchFlag: () =>
      !launchedWithActsFlag || (!actsFlagRetired && isFullAccessConfirmed()),
  };
}

/** Whether an incoming permission request is actually a question for the User (never auto-answered). */
function isQuestionPermission(
  params: Record<string, unknown>,
  mergedToolCall?: Record<string, unknown>,
): boolean {
  const toolCall = mergedToolCall ?? object(params.toolCall);
  if (text(toolCall.toolCallId).startsWith("interaction_")) return true;
  if (text(toolCall.kind).toLowerCase() === "question") return true;
  if (text(params.kind).toLowerCase() === "question") return true;
  return false;
}

/**
 * Decides how IncarnaMind answers an incoming ACP `session/request_permission`:
 * 1. Nobody can answer (Stop, steer, teardown, loading, not ready, wrong session) -> `cancelled`.
 * 2. Question asks (`interaction_*` ids, kind `question`) -> always a User card.
 * 3. Confirmed Acts mode (not plan) with standard options and `allow_once` -> `allow_once`.
 * 4. Otherwise (Asks first, disagreeing state, plan mode, or non-standard options) -> User card or refusal.
 */
export function decideAcpPermission(input: {
  canAnswer: boolean;
  state: AcpPermissionState;
  params: Record<string, unknown>;
  toolCall?: Record<string, unknown>;
}): AcpPermissionDecision {
  if (!input.canAnswer) {
    return { kind: "respond", response: { outcome: { outcome: "cancelled" } } };
  }
  if (isQuestionPermission(input.params, input.toolCall)) {
    return { kind: "card" };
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

/**
 * Maps an ACP program's live mode id to what the picker reports as the User's own setting.
 * A live mode outside `config.actsModes` is never reported under IncarnaMind's `"auto"` or
 * `"default"` ids (so a classifier mode like Qwen/Antigravity `"auto"` never shows as
 * `"On its own"`): it is reported with the program's display name for that mode instead.
 */
export function reportableAcpOwnMode(
  live: string,
  config: AcpPermissionModeConfig | undefined,
  defaultMode?: string,
  modeNames?: Readonly<Record<string, string>>,
): string | null {
  if (live === "") return config?.inspectsActsMode || acpAnswersRequests(config) ? "default" : null;
  if (config?.planModes?.has(live) || live === "plan") return "plan";
  if (config?.values?.ask !== undefined && live === config.values.ask) return "default";
  if (config?.inspectsActsMode && live === (defaultMode ?? "build")) return "default";
  if (config?.actsModes.has(live)) return live;
  if (live === "auto" || live === "default") {
    const named = modeNames?.[live]?.trim();
    if (named && named !== "auto" && named !== "default") return named;
    return live === "auto" ? "Auto" : "Default";
  }
  return live;
}

const MODE_WRITE_TIMEOUT_MS = 10_000;

export interface AcpModeWriteOutcome {
  status: "confirmed" | "rejected" | "unanswered";
  explicit: string;
}

export function acpModeWriteRequest(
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

export function sendAcpModeWrite(options: {
  rpc: AcpModeRpcWriter;
  sessionId: string;
  selector: AcpModeSelector;
  target: string;
  signal: AbortSignal;
  extractMode(result: Record<string, unknown>): string;
  onReply?(outcome: AcpModeWriteOutcome): OwnAiEnd | undefined;
}): Promise<AcpModeWriteOutcome> {
  const { rpc, sessionId, selector, target, signal } = options;
  const req = acpModeWriteRequest(sessionId, selector, target);
  if (!req) return Promise.resolve({ status: "rejected", explicit: "" });
  return new Promise<AcpModeWriteOutcome>((resolve) => {
    let done = false;
    const finish = (status: AcpModeWriteOutcome["status"], explicit = "") => {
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
        return options.onReply?.({ status: "rejected", explicit: "" });
      }
      const result = object(reply.result);
      const explicit = options.extractMode(result);
      const confirmed =
        explicit !== ""
          ? explicit === target
          : req.method === "session/set_mode" && !Array.isArray(result.configOptions);
      const status: AcpModeWriteOutcome["status"] = confirmed ? "confirmed" : "unanswered";
      finish(status, explicit);
      return options.onReply?.({ status, explicit });
    });
  });
}

export { createAcpModeController } from "./acpModeControl";
