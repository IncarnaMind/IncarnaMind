import { isAbsolute } from "node:path";
import {
  isPlainObject,
  isValidString,
  parseTomlValue,
  serializeTomlValue,
  type TomlTable,
  type TomlValue,
  tomlInlineStringTable,
  tomlKey,
  tomlString,
} from "./codexProviderToml";

export type { TomlTable, TomlValue };

export interface CodexProviderSpec {
  name?: string;
  base_url?: string;
  env_key?: string;
  wire_api?: string;
  query_params?: Record<string, string>;
  http_headers?: Record<string, string>;
  env_http_headers?: Record<string, string>;
  experimental_bearer_token?: string;
  requires_openai_auth?: boolean;
  supports_websockets?: boolean;
  request_max_retries?: number;
  stream_max_retries?: number;
  stream_idle_timeout_ms?: number;
  websocket_connect_timeout_ms?: number;
  project_id?: string;
  location?: string;
  credential_file?: string;
  auth?: TomlTable;
}

export interface CodexUserProvider {
  model: string | null;
  modelProvider: string | null;
  provider: CodexProviderSpec | null;
  providerInvalid?: boolean;
}

const STRING_KEYS = [
  "name",
  "base_url",
  "env_key",
  "wire_api",
  "project_id",
  "location",
  "credential_file",
  "experimental_bearer_token",
] as const;
const BOOL_KEYS = ["requires_openai_auth", "supports_websockets"] as const;
const INT_KEYS = [
  "request_max_retries",
  "stream_max_retries",
  "stream_idle_timeout_ms",
  "websocket_connect_timeout_ms",
] as const;
const MAP_KEYS = ["query_params", "http_headers", "env_http_headers"] as const;

export const stringField = (rec: Record<string, unknown>, key: string): string | undefined => {
  const value = rec[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

const stringMapField = (
  rec: Record<string, unknown>,
  key: string,
): { ok: true; value: Record<string, string> | undefined } | { ok: false } => {
  const raw = rec[key];
  if (!isPlainObject(raw)) return { ok: true, value: undefined };
  const out: Record<string, string> = Object.create(null);
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") {
      if (!isValidString(k) || !isValidString(v)) return { ok: false };
      out[k] = v;
      count++;
    }
  }
  return { ok: true, value: count > 0 ? out : undefined };
};

/**
 * Validates and copies a provider's `[model_providers.<id>.auth]` block from `config/read`.
 * Top-level `null`/`undefined` fields (Codex's unset optional struct fields) are omitted;
 * a non-object, empty, or unserializable `auth` block fails closed (`ok: false`, #4110).
 */
export function parseProviderAuth(
  raw: unknown,
): { ok: true; auth: TomlTable | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, auth: undefined };
  if (!isPlainObject(raw)) return { ok: false };
  const seen = new Set<object>([raw]);
  const out: Record<string, TomlValue> = Object.create(null);
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined || val === null) continue;
    if (!isValidString(key)) return { ok: false };
    if (key === "cwd" && (typeof val !== "string" || !isAbsolute(val))) return { ok: false };
    const parsed = parseTomlValue(val, 1, seen);
    if (!parsed.ok) return { ok: false };
    out[key] = parsed.value;
  }
  return Object.keys(out).length > 0 ? { ok: true, auth: out } : { ok: false };
}

/**
 * Codex's `ModelProviderInfo::validate` (`codex-rs/model-provider-info/src/lib.rs`) rejects `auth`
 * combined with `env_key`, `experimental_bearer_token`, or `requires_openai_auth` (#4819).
 */
export const hasConflictingProviderAuth = (provider: CodexProviderSpec): boolean =>
  provider.auth !== undefined &&
  (provider.env_key !== undefined ||
    provider.experimental_bearer_token !== undefined ||
    provider.requires_openai_auth === true);

export function parseProviderSpec(raw: unknown): CodexProviderSpec | null {
  if (!isPlainObject(raw)) return null;
  const spec: CodexProviderSpec = {};
  for (const key of STRING_KEYS) {
    const val = stringField(raw, key);
    if (val !== undefined) {
      if (!isValidString(val)) return null;
      spec[key] = val;
    }
  }
  for (const key of BOOL_KEYS) {
    if (typeof raw[key] === "boolean") spec[key] = raw[key];
  }
  for (const key of INT_KEYS) {
    const val = raw[key];
    if (typeof val === "number" && Number.isInteger(val) && val >= 0) spec[key] = val;
  }
  for (const key of MAP_KEYS) {
    const parsed = stringMapField(raw, key);
    if (!parsed.ok) return null;
    if (parsed.value !== undefined) spec[key] = parsed.value;
  }
  const auth = parseProviderAuth(raw.auth);
  if (!auth.ok) return null;
  if (auth.auth !== undefined) spec.auth = auth.auth;
  const hasRawConflictField =
    typeof raw.env_key === "string" || typeof raw.experimental_bearer_token === "string";
  if (spec.auth !== undefined && (hasRawConflictField || hasConflictingProviderAuth(spec))) {
    return null;
  }
  return Object.keys(spec).length > 0 ? spec : null;
}

export function isCustomProviderConfigured(
  userProvider: CodexUserProvider | null,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (userProvider?.modelProvider && userProvider.modelProvider !== "openai") return true;
  if (userProvider?.provider?.base_url) return true;
  return typeof env.OPENAI_BASE_URL === "string" && env.OPENAI_BASE_URL !== "";
}

export function isCustomProviderReady(
  userProvider: CodexUserProvider | null,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (
    !userProvider ||
    userProvider.providerInvalid ||
    !isCustomProviderConfigured(userProvider, env)
  )
    return false;
  const provider = userProvider.provider;
  if (!provider || provider.requires_openai_auth === true || hasConflictingProviderAuth(provider)) {
    return false;
  }
  if (provider.auth) return true;
  if (provider.env_key) return Boolean(env[provider.env_key]);
  if (provider.experimental_bearer_token || provider.query_params || provider.http_headers) {
    return true;
  }
  return provider.requires_openai_auth === false;
}

/**
 * Serializes the User's active Codex provider into TOML for a private `0o600` `config.toml` inside
 * the Check's own temporary `CODEX_HOME`, quoting the provider table key so dotted ids stay exact
 * and keeping every secret-bearing field (`query_params`, `http_headers`,
 * `experimental_bearer_token`, `auth`) out of command-line arguments.
 */
export function serializeCodexProviderConfig(userProvider: CodexUserProvider): string | null {
  if (userProvider.providerInvalid) return null;
  const lines: string[] = [];
  if (userProvider.model) {
    const model = tomlString(userProvider.model);
    if (model === null) return null;
    lines.push(`model = ${model}`);
  }
  if (userProvider.modelProvider) {
    const providerId = tomlString(userProvider.modelProvider);
    if (providerId === null) return null;
    lines.push(`model_provider = ${providerId}`);
  }
  const spec = userProvider.provider;
  if (spec) {
    if (hasConflictingProviderAuth(spec)) return null;
    const providerKey = tomlString(userProvider.modelProvider ?? "openai");
    if (providerKey === null) return null;
    if (lines.length > 0) lines.push("");
    lines.push(`[model_providers.${providerKey}]`);
    for (const key of STRING_KEYS) {
      const val = spec[key];
      if (val !== undefined) {
        const formatted = tomlString(val);
        if (formatted === null) return null;
        lines.push(`${key} = ${formatted}`);
      }
    }
    for (const key of BOOL_KEYS) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${val ? "true" : "false"}`);
    }
    for (const key of INT_KEYS) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${String(val)}`);
    }
    for (const key of MAP_KEYS) {
      const val = spec[key];
      if (val !== undefined) {
        const formatted = tomlInlineStringTable(val);
        if (formatted === null) return null;
        lines.push(`${key} = ${formatted}`);
      }
    }
    if (spec.auth !== undefined) {
      const entries = Object.entries(spec.auth);
      if (!isPlainObject(spec.auth) || entries.length === 0) return null;
      lines.push("");
      lines.push(`[model_providers.${providerKey}.auth]`);
      const seen = new Set<object>([spec.auth]);
      for (const [key, val] of entries) {
        const formattedKey = tomlKey(key);
        if (formattedKey === null) return null;
        if (key === "cwd" && (typeof val !== "string" || !isAbsolute(val))) return null;
        const serialized = serializeTomlValue(val, 1, seen);
        if (serialized === null) return null;
        lines.push(`${formattedKey} = ${serialized}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}
