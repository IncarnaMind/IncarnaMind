/**
 * Parses ACP v1 `session/new`, `session/resume`, `session/load`, `session/set_config_option`, and
 * `session/update` mode/model configuration payloads (#4049).
 */
import type { OwnAiEnd, OwnAiFailure, OwnAiModel } from "../core/adapters";
import type { AgentLaunch } from "../core/api";
import { OutputTooLargeError, object, UnreadableLineError } from "./agentCommand";

const text = (value: unknown) => (typeof value === "string" ? value : "");

export interface ParsedAcpConfig {
  models: OwnAiModel[];
  currentModel: string;
  /** Advertised `configOptions` id whose category (or id) is `"model"`, or null if absent. */
  modelConfigId: string | null;
  activeMode: string;
  /** Display names advertised for ACP modes (by mode id), when the program provides them. */
  modeNames: Record<string, string>;
}

/** Reads models, current model, advertised model option id and active mode from ACP `configOptions` or `models`/`modes`. */
export function acpConfigOf(
  result: Record<string, unknown>,
  defaultMode = "build",
): ParsedAcpConfig {
  const options = Array.isArray(result.configOptions) ? result.configOptions.map(object) : [];
  let currentModel = "";
  let modelConfigId: string | null = null;
  const models: OwnAiModel[] = [];
  let activeMode = "";
  const modeNames: Record<string, string> = {};
  const recordModeOption = (raw: unknown) => {
    const item = object(raw);
    if (Array.isArray(item.options)) {
      for (const nested of item.options) recordModeOption(nested);
      return;
    }
    const id = text(item.value) || text(item.id) || text(item.modeId);
    const name = text(item.name);
    if (id !== "" && name !== "" && modeNames[id] === undefined) modeNames[id] = name;
  };
  const modelOption =
    options.find((option) => text(option.category) === "model") ??
    options.find((option) => text(option.id) === "model");
  if (modelOption) {
    modelConfigId = text(modelOption.id) || "model";
    currentModel = text(modelOption.currentValue);
    const list = Array.isArray(modelOption.options) ? modelOption.options : [];
    const pushModel = (raw: unknown) => {
      if (typeof raw === "string") {
        if (raw !== "") {
          models.push({ value: raw, resolvedModel: raw, displayName: raw, description: "" });
        }
        return;
      }
      const item = object(raw);
      if (Array.isArray(item.options)) {
        for (const nested of item.options) pushModel(nested);
        return;
      }
      const value = text(item.value);
      if (value === "") return;
      models.push({
        value,
        resolvedModel: value,
        displayName: text(item.name) || value,
        description: text(item.description),
      });
    };
    for (const raw of list) pushModel(raw);
  }
  const modeOption =
    options.find((option) => text(option.category) === "mode") ??
    options.find((option) => text(option.id) === "mode");
  if (modeOption) {
    const value = text(modeOption.currentValue);
    if (value !== "") activeMode = value;
    if (Array.isArray(modeOption.options)) {
      for (const raw of modeOption.options) recordModeOption(raw);
    }
  }
  const sessionModes = object(result.modes);
  if (Array.isArray(sessionModes.availableModes)) {
    for (const raw of sessionModes.availableModes) recordModeOption(raw);
  }
  const sessionModels = object(result.models);
  if (currentModel === "") currentModel = text(sessionModels.currentModelId);
  if (models.length === 0 && Array.isArray(sessionModels.availableModels)) {
    for (const raw of sessionModels.availableModels) {
      const item = object(raw);
      const value = text(item.modelId) || text(item.id) || text(item.value);
      if (value === "") continue;
      models.push({
        value,
        resolvedModel: value,
        displayName: text(item.name) || value,
        description: text(item.description),
      });
    }
  }
  if (activeMode === "") {
    activeMode = text(sessionModes.currentModeId) || defaultMode;
  }
  return { models, currentModel, modelConfigId, activeMode, modeNames };
}

export interface AcpModeOptionTarget {
  readonly category: string;
  readonly id: string;
}

export interface AcpModeSelector {
  readonly modeConfigId: string | null;
  readonly hasModesState: boolean;
}

/** Reads whether the session advertises a permission/mode config option id or legacy `modes` state. */
export function parseAcpModeSelector(
  result: Record<string, unknown>,
  selector?: AcpModeOptionTarget,
): AcpModeSelector {
  const options = Array.isArray(result.configOptions) ? result.configOptions.map(object) : [];
  if (selector) {
    const permOption =
      options.find((option) => text(option.category) === selector.category) ??
      options.find((option) => text(option.id) === selector.id);
    return {
      modeConfigId: permOption ? text(permOption.id) || selector.id : null,
      hasModesState: false,
    };
  }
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

/** Reads an explicit permission mode from a `current_mode_update` or `config_option_update`, or `""` if none is present. */
export function explicitModeOf(
  update: Record<string, unknown>,
  selector?: AcpModeOptionTarget,
  planModes?: ReadonlySet<string>,
): string {
  const options = Array.isArray(update.configOptions) ? update.configOptions.map(object) : [];
  const modeOption =
    options.find((option) => text(option.category) === "mode") ??
    options.find((option) => text(option.id) === "mode");
  const interactionMode =
    text(update.currentModeId) ||
    (modeOption ? text(modeOption.currentValue) : "") ||
    text(object(update.modes).currentModeId);
  if (selector) {
    if (interactionMode !== "" && (planModes?.has(interactionMode) || interactionMode === "plan")) {
      return interactionMode;
    }
    const permOption =
      options.find((option) => text(option.category) === selector.category) ??
      options.find((option) => text(option.id) === selector.id);
    return permOption ? text(permOption.currentValue) : "";
  }
  return interactionMode;
}

/** Default ACP JSON-RPC error classification into IncarnaMind's failure categories. */
export function defaultAcpFailure(error: unknown): OwnAiFailure {
  const message = text(object(error).message);
  if (/unauthorized|authentication|not signed in|invalid.*key/i.test(message)) {
    return "signed-out";
  }
  if (/rate.?limit|quota|usage.?limit|too many requests|429/i.test(message)) return "plan-limit";
  if (/billing|insufficient.*credit|payment/i.test(message)) return "billing";
  return "service";
}

/** Classifies a failed ACP `initialize` response: keeps auth/limit/billing reasons, else `"no-answer"`. */
export function acpInitializeFailure(
  message: Record<string, unknown>,
  failureOf: (error: unknown) => OwnAiFailure,
): OwnAiFailure | null {
  if (message.error !== undefined) {
    const classified = failureOf(message.error);
    return classified === "signed-out" || classified === "plan-limit" || classified === "billing"
      ? classified
      : "no-answer";
  }
  return object(message.result).protocolVersion === 1 ? null : "no-answer";
}

/** Classifies a caught ACP turn error before or after `initialize` (#4213); returns null to rethrow. */
export function acpTurnErrorFailure(
  error: unknown,
  aborted: boolean,
  failedAsync: OwnAiEnd | null,
  lastUnreadable: string,
  initialized: boolean,
  classifyUnreadable?: (line: string) => OwnAiFailure | null,
): OwnAiEnd | null {
  if (aborted) return null;
  if (failedAsync !== null) return failedAsync;
  if (error instanceof UnreadableLineError && lastUnreadable !== "" && classifyUnreadable) {
    const reason = classifyUnreadable(lastUnreadable);
    if (reason !== null) return { kind: "failed", reason };
  }
  if (object(error).code === "ENOENT") return { kind: "failed", reason: "missing" };
  if (!initialized && !(error instanceof OutputTooLargeError)) {
    return { kind: "failed", reason: "no-answer" };
  }
  return null;
}

/** Whether an ACP JSON-RPC error means the session no longer exists (protocol code `-32002` only). */
export function missingAcpSession(error: unknown): boolean {
  return object(error).code === -32002;
}

/** Builds an ACP v1 stdio `mcpServers` entry for IncarnaMind's per-run grant server. */
export function acpStdioMcpServer(name: string, server: AgentLaunch): Record<string, unknown> {
  return {
    name,
    command: server.command,
    args: [...server.args],
    env: Object.entries(server.env).map(([envName, value]) => ({ name: envName, value })),
  };
}

export type AcpEndTurnAction = "done" | "background" | "settle";

export interface AcpBackgroundOptions {
  settleMs?: number;
  canSettle: () => boolean;
  onSettle: () => void;
}

export interface AcpBackgroundTracker {
  markChildUpdatesSupported(): void;
  startRequest(): void;
  onToolCompleted(toolCall: Record<string, unknown>): "helper" | "shell" | null;
  onParentToolCompleted(): void;
  onChildStatus(childSessionId: string, status: string): "opened" | "closed" | null;
  onEndTurn(): AcpEndTurnAction;
  onParentEvent(messageId?: string): boolean;
  onParentReply(): void;
  onAskDenied(): void;
  armSettle(): void;
  cancelSettle(): void;
  dispose(): void;
  open(): number;
  hasOpenHelper(): boolean;
  hasOpenShell(): boolean;
  isLive(): boolean;
  isQuietWaiting(): boolean;
  waitedOnBackground(): boolean;
  repliedAfterBackground(): boolean;
}

export interface AcpBackgroundSupport {
  childUpdateMethod: string;
  isChildSession(params: Record<string, unknown>, update: Record<string, unknown>): boolean;
  supportsChildUpdates(agentCapabilities: Record<string, unknown>): boolean;
  create(options: AcpBackgroundOptions): AcpBackgroundTracker;
}

export const NOOP_ACP_BACKGROUND: AcpBackgroundTracker = {
  markChildUpdatesSupported() {},
  startRequest() {},
  onToolCompleted: () => null,
  onParentToolCompleted() {},
  onChildStatus: () => null,
  onEndTurn: () => "done",
  onParentEvent: () => false,
  onParentReply() {},
  onAskDenied() {},
  armSettle() {},
  cancelSettle() {},
  dispose() {},
  open: () => 0,
  hasOpenHelper: () => false,
  hasOpenShell: () => false,
  isLive: () => false,
  isQuietWaiting: () => false,
  waitedOnBackground: () => false,
  repliedAfterBackground: () => false,
};
