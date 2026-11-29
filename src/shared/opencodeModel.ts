import type { ExternalService } from "../core/api";

/**
 * OpenCode's own hosted inference service (`opencode.ai`), used by `opencode/*` models when the
 * User has not set up another provider or picks an OpenCode-hosted model (#3653, ADR-0022).
 */
export const OPENCODE_HOSTED_SERVICE: ExternalService = {
  id: "opencode-hosted",
  name: "OpenCode (opencode.ai)",
  agentClient: "opencode",
};

function modelParts(model: string): { provider: string; name: string } | null {
  const trimmed = model.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return null;
  const provider = trimmed.slice(0, slash).trim();
  const name = trimmed.slice(slash + 1).trim();
  if (provider === "" || name === "") return null;
  return { provider, name };
}

/**
 * Whether `model` explicitly names a model hosted on OpenCode's own servers (`opencode/*`,
 * case-insensitive provider with a non-empty model name after `/`).
 */
export function isOpenCodeHostedModel(model: string): boolean {
  const parts = modelParts(model);
  return parts !== null && parts.provider.toLowerCase() === "opencode";
}

/**
 * Whether sending a prompt on `model` requires OpenCode hosted-model consent first. Returns `false`
 * only when `model` names an explicit non-`opencode` provider and model name (such as
 * `anthropic/…`, `openai/…`, or `ollama/…`); an empty model, an unnamed provider, or an
 * `opencode/*` model fails closed and asks first.
 */
export function needsOpenCodeHostedConsent(model: string): boolean {
  const parts = modelParts(model);
  if (parts === null) return true;
  return parts.provider.toLowerCase() === "opencode";
}
