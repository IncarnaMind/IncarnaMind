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
