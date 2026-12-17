import type { CodexUserProvider } from "./codex";

const tomlInlineStringTable = (entries: Readonly<Record<string, string>>) =>
  `{ ${Object.entries(entries)
    .map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`)
    .join(", ")} }`;

/**
 * Serializes the User's active Codex provider into TOML for a private `0o600` `config.toml` inside
 * the Check's own temporary `CODEX_HOME`, quoting the provider table key so dotted ids stay exact
 * and keeping every secret-bearing field (`query_params`, `http_headers`,
 * `experimental_bearer_token`) out of command-line arguments.
 */
export function serializeCodexProviderConfig(userProvider: CodexUserProvider): string | null {
  if (userProvider.providerInvalid) return null;
  const lines: string[] = [];
  if (userProvider.model) lines.push(`model = ${JSON.stringify(userProvider.model)}`);
  if (userProvider.modelProvider) {
    lines.push(`model_provider = ${JSON.stringify(userProvider.modelProvider)}`);
  }
  const spec = userProvider.provider;
  if (spec) {
    const providerKey = userProvider.modelProvider ?? "openai";
    if (lines.length > 0) lines.push("");
    lines.push(`[model_providers.${JSON.stringify(providerKey)}]`);
    for (const key of [
      "name",
      "base_url",
      "env_key",
      "wire_api",
      "project_id",
      "location",
      "credential_file",
      "experimental_bearer_token",
    ] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${JSON.stringify(val)}`);
    }
    for (const key of ["requires_openai_auth", "supports_websockets"] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${val ? "true" : "false"}`);
    }
    for (const key of [
      "request_max_retries",
      "stream_max_retries",
      "stream_idle_timeout_ms",
      "websocket_connect_timeout_ms",
    ] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${String(val)}`);
    }
    for (const key of ["query_params", "http_headers", "env_http_headers"] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${tomlInlineStringTable(val)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

