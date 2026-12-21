export type TomlValue =
  | string
  | number
  | boolean
  | readonly TomlValue[]
  | { readonly [key: string]: TomlValue };

export type TomlTable = Readonly<Record<string, TomlValue>>;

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

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const MAX_TOML_DEPTH = 8;

const isValidString = (value: string) => !LONE_SURROGATE.test(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const tomlKey = (key: string) => (BARE_KEY.test(key) ? key : JSON.stringify(key));

export const stringField = (rec: Record<string, unknown>, key: string): string | undefined => {
  const value = rec[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

const stringMapField = (
  rec: Record<string, unknown>,
  key: string,
): Record<string, string> | undefined => {
  const raw = rec[key];
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") {
      out[k] = v;
      count++;
    }
  }
  return count > 0 ? out : undefined;
};

function parseTomlValue(
  raw: unknown,
  depth: number,
  seen: Set<object>,
): { ok: true; value: TomlValue } | { ok: false } {
  if (depth > MAX_TOML_DEPTH) return { ok: false };
  if (typeof raw === "string") {
    return isValidString(raw) ? { ok: true, value: raw } : { ok: false };
  }
  if (typeof raw === "boolean") return { ok: true, value: raw };
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? { ok: true, value: Object.is(raw, -0) ? 0 : raw } : { ok: false };
  }
  if (Array.isArray(raw)) {
    if (seen.has(raw)) return { ok: false };
    seen.add(raw);
    const items: TomlValue[] = [];
    for (const element of raw) {
      const parsed = parseTomlValue(element, depth + 1, seen);
      if (!parsed.ok) {
        seen.delete(raw);
        return { ok: false };
      }
      items.push(parsed.value);
    }
    seen.delete(raw);
    return { ok: true, value: items };
  }
  if (isPlainObject(raw)) {
    if (seen.has(raw)) return { ok: false };
    seen.add(raw);
    const out: Record<string, TomlValue> = {};
    for (const [key, val] of Object.entries(raw)) {
      if (!isValidString(key)) {
        seen.delete(raw);
        return { ok: false };
      }
      const parsed = parseTomlValue(val, depth + 1, seen);
      if (!parsed.ok) {
        seen.delete(raw);
        return { ok: false };
      }
      out[key] = parsed.value;
    }
    seen.delete(raw);
    return { ok: true, value: out };
  }
  return { ok: false };
}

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
  const out: Record<string, TomlValue> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined || val === null) continue;
    if (!isValidString(key)) return { ok: false };
    const parsed = parseTomlValue(val, 1, seen);
    if (!parsed.ok) return { ok: false };
    out[key] = parsed.value;
  }
  return Object.keys(out).length > 0 ? { ok: true, auth: out } : { ok: false };
}

export function parseProviderSpec(raw: unknown): CodexProviderSpec | null {
  if (!isPlainObject(raw)) return null;
  const spec: CodexProviderSpec = {};
  for (const key of STRING_KEYS) {
    const val = stringField(raw, key);
    if (val !== undefined) spec[key] = val;
  }
  for (const key of BOOL_KEYS) {
    if (typeof raw[key] === "boolean") spec[key] = raw[key];
  }
  for (const key of INT_KEYS) {
    const val = raw[key];
    if (typeof val === "number" && Number.isInteger(val) && val >= 0) spec[key] = val;
  }
  for (const key of MAP_KEYS) {
    const val = stringMapField(raw, key);
    if (val !== undefined) spec[key] = val;
  }
  const auth = parseProviderAuth(raw.auth);
  if (!auth.ok) return null;
  if (auth.auth !== undefined) spec.auth = auth.auth;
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
  if (!provider || provider.requires_openai_auth === true) return false;
  if (provider.auth) return true;
  if (provider.env_key) return Boolean(env[provider.env_key]);
  if (provider.experimental_bearer_token || provider.query_params || provider.http_headers) {
    return true;
  }
  return provider.requires_openai_auth === false;
}

function serializeTomlValue(value: TomlValue, depth: number, seen: Set<object>): string | null {
  if (depth > MAX_TOML_DEPTH) return null;
  if (typeof value === "string") return isValidString(value) ? JSON.stringify(value) : null;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isFinite(value) ? (Object.is(value, -0) ? "0" : String(value)) : null;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const items: string[] = [];
    for (const element of value) {
      const serialized = serializeTomlValue(element, depth + 1, seen);
      if (serialized === null) {
        seen.delete(value);
        return null;
      }
      items.push(serialized);
    }
    seen.delete(value);
    return `[${items.join(", ")}]`;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const pairs: string[] = [];
    for (const [key, val] of Object.entries(value)) {
      if (!isValidString(key)) {
        seen.delete(value);
        return null;
      }
      const serialized = serializeTomlValue(val as TomlValue, depth + 1, seen);
      if (serialized === null) {
        seen.delete(value);
        return null;
      }
      pairs.push(`${tomlKey(key)} = ${serialized}`);
    }
    seen.delete(value);
    return `{ ${pairs.join(", ")} }`;
  }
  return null;
}

const tomlInlineStringTable = (entries: Readonly<Record<string, string>>) =>
  `{ ${Object.entries(entries)
    .map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`)
    .join(", ")} }`;

/**
 * Serializes the User's active Codex provider into TOML for a private `0o600` `config.toml` inside
 * the Check's own temporary `CODEX_HOME`, quoting the provider table key so dotted ids stay exact
 * and keeping every secret-bearing field (`query_params`, `http_headers`,
 * `experimental_bearer_token`, `auth`) out of command-line arguments.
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
    for (const key of STRING_KEYS) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${JSON.stringify(val)}`);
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
      if (val !== undefined) lines.push(`${key} = ${tomlInlineStringTable(val)}`);
    }
    if (spec.auth !== undefined) {
      const entries = Object.entries(spec.auth);
      if (!isPlainObject(spec.auth) || entries.length === 0) return null;
      lines.push("");
      lines.push(`[model_providers.${JSON.stringify(providerKey)}.auth]`);
      const seen = new Set<object>([spec.auth]);
      for (const [key, val] of entries) {
        if (!isValidString(key)) return null;
        const serialized = serializeTomlValue(val, 1, seen);
        if (serialized === null) return null;
        lines.push(`${tomlKey(key)} = ${serialized}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}
