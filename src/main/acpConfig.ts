/**
 * Parses ACP v1 `session/new`, `session/resume`, `session/load`, `session/set_config_option`, and
 * `session/update` mode/model configuration payloads (#4049).
 */
import type { OwnAiModel } from "../core/adapters";
import { object } from "./agentCommand";

const text = (value: unknown) => (typeof value === "string" ? value : "");

export interface ParsedAcpConfig {
  models: OwnAiModel[];
  currentModel: string;
  /** Advertised `configOptions` id whose category (or id) is `"model"`, or null if absent. */
  modelConfigId: string | null;
  activeMode: string;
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
    activeMode = text(object(result.modes).currentModeId) || defaultMode;
  }
  return { models, currentModel, modelConfigId, activeMode };
}

/** Reads an explicit permission mode from a `current_mode_update` or `config_option_update`, or `""` if none is present. */
export function explicitModeOf(update: Record<string, unknown>): string {
  const direct = text(update.currentModeId);
  if (direct !== "") return direct;
  const options = Array.isArray(update.configOptions) ? update.configOptions.map(object) : [];
  const modeOption =
    options.find((option) => text(option.category) === "mode") ??
    options.find((option) => text(option.id) === "mode");
  if (modeOption) {
    const value = text(modeOption.currentValue);
    if (value !== "") return value;
  }
  return text(object(update.modes).currentModeId);
}
