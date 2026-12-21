export type TomlValue =
  | string
  | number
  | boolean
  | readonly TomlValue[]
  | { readonly [key: string]: TomlValue };

export type TomlTable = Readonly<Record<string, TomlValue>>;

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const MAX_TOML_DEPTH = 8;

export const isValidString = (value: string): boolean => !LONE_SURROGATE.test(value);

/** Escapes a valid Unicode scalar string as a TOML v1.0 basic string, including U+007F (DEL, #4819). */
export const tomlString = (value: string): string | null =>
  isValidString(value) ? JSON.stringify(value).replace(/\u007f/g, "\\u007f") : null;

export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export const tomlKey = (key: string): string | null => (BARE_KEY.test(key) ? key : tomlString(key));

export function parseTomlValue(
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
    const out: Record<string, TomlValue> = Object.create(null);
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

export function serializeTomlValue(
  value: TomlValue,
  depth: number,
  seen: Set<object>,
): string | null {
  if (depth > MAX_TOML_DEPTH) return null;
  if (typeof value === "string") return tomlString(value);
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
      const formattedKey = tomlKey(key);
      if (formattedKey === null) {
        seen.delete(value);
        return null;
      }
      const serialized = serializeTomlValue(val as TomlValue, depth + 1, seen);
      if (serialized === null) {
        seen.delete(value);
        return null;
      }
      pairs.push(`${formattedKey} = ${serialized}`);
    }
    seen.delete(value);
    return `{ ${pairs.join(", ")} }`;
  }
  return null;
}

export function tomlInlineStringTable(entries: Readonly<Record<string, string>>): string | null {
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(entries)) {
    const formattedKey = tomlString(key);
    const formattedVal = tomlString(value);
    if (formattedKey === null || formattedVal === null) return null;
    pairs.push(`${formattedKey} = ${formattedVal}`);
  }
  return `{ ${pairs.join(", ")} }`;
}
