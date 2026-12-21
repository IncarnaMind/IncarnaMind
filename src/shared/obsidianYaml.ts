import { CORE_SCHEMA, load } from "js-yaml";

/** Largest YAML front matter block parsed, in UTF-16 code units; larger blocks stay broken YAML. */
export const MAX_FRONT_MATTER_SIZE = 64 * 1024;
/** Maximum total values counted while walking parsed YAML (including through aliases). */
export const MAX_FRONT_MATTER_VALUES = 2_000;
/** Maximum length of one alias (guards recursive pinyin reading expansion in `matcher.ts`). */
export const MAX_ALIAS_LENGTH = 200;
/** Maximum number of aliases extracted from one note. */
export const MAX_ALIASES = 50;
const MAX_FRONT_MATTER_DEPTH = 64;

export type ObsidianPropertyScalar =
  | { kind: "text"; value: string }
  | { kind: "number"; value: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "date"; value: string; hasTime: boolean }
  | { kind: "empty" };

export type ObsidianPropertyValue =
  | ObsidianPropertyScalar
  | { kind: "list"; items: ObsidianPropertyScalar[] };

export interface ObsidianPropertyEntry {
  key: string;
  value: ObsidianPropertyValue;
}

export type ObsidianProperties =
  | { kind: "none" }
  | { kind: "parsed"; entries: ObsidianPropertyEntry[] }
  | { kind: "broken"; raw: string };

export interface ExtractedFrontMatter {
  properties: ObsidianProperties;
  aliases: string[];
  /** Character offset in `source` where the note body starts after front matter. */
  bodyStart: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Walks `value` through YAML aliases without memoizing; returns false once budget or depth runs out. */
function withinValueBudget(value: unknown, budget: { left: number }, depth = 0): boolean {
  if (--budget.left < 0 || depth > MAX_FRONT_MATTER_DEPTH) return false;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!withinValueBudget(item, budget, depth + 1)) return false;
    }
    return true;
  }
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) {
      if (!withinValueBudget(entry, budget, depth + 1)) return false;
    }
  }
  return true;
}

function toScalar(value: unknown): ObsidianPropertyScalar {
  if (value === null || value === undefined) return { kind: "empty" };
  if (typeof value === "boolean") return { kind: "boolean", value };
  if (typeof value === "number") return { kind: "number", value };
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (ISO_DATE.test(trimmed)) return { kind: "date", value: trimmed, hasTime: false };
    if (ISO_DATETIME.test(trimmed)) {
      return { kind: "date", value: trimmed.replace(" ", "T"), hasTime: true };
    }
    return { kind: "text", value };
  }
  try {
    return { kind: "text", value: JSON.stringify(value) };
  } catch {
    return { kind: "text", value: String(value) };
  }
}

function toPropertyValue(value: unknown): ObsidianPropertyValue {
  if (Array.isArray(value)) {
    return { kind: "list", items: value.map(toScalar) };
  }
  return toScalar(value);
}

function scalarAlias(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    return trimmed.length > MAX_ALIAS_LENGTH
      ? trimmed.slice(0, MAX_ALIAS_LENGTH).trim() || null
      : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function extractAliases(record: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  const aliases: string[] = [];
  const add = (raw: unknown) => {
    if (aliases.length >= MAX_ALIASES) return;
    const text = scalarAlias(raw);
    if (text === null || seen.has(text)) return;
    seen.add(text);
    aliases.push(text);
  };
  for (const key of ["aliases", "alias"] as const) {
    if (!(key in record)) continue;
    const value = record[key];
    if (Array.isArray(value)) {
      for (const item of value) add(item);
    } else {
      add(value);
    }
  }
  return aliases;
}

/**
 * Extracts and safely parses Obsidian YAML front matter from the top of `source`.
 * Both valid and broken YAML blocks are excluded from the note body; broken or oversized
 * blocks are returned verbatim as `{ kind: "broken", raw }`.
 */
export function extractObsidianFrontMatter(source: string): ExtractedFrontMatter {
  const firstBreak = source.indexOf("\n");
  if (firstBreak < 0) return { properties: { kind: "none" }, aliases: [], bodyStart: 0 };
  const firstLine = source.slice(0, firstBreak).replace(/\r$/, "");
  if (!/^---[ \t]*$/.test(firstLine)) {
    return { properties: { kind: "none" }, aliases: [], bodyStart: 0 };
  }

  let cursor = firstBreak + 1;
  let closeStart = -1;
  let afterClose = -1;
  while (cursor <= source.length) {
    const nextBreak = source.indexOf("\n", cursor);
    const lineEnd = nextBreak < 0 ? source.length : nextBreak;
    const line = source.slice(cursor, lineEnd).replace(/\r$/, "");
    if (/^---[ \t]*$/.test(line)) {
      closeStart = cursor;
      afterClose = nextBreak < 0 ? source.length : nextBreak + 1;
      break;
    }
    if (nextBreak < 0) break;
    cursor = nextBreak + 1;
  }

  if (closeStart < 0) return { properties: { kind: "none" }, aliases: [], bodyStart: 0 };

  const raw = source.slice(firstBreak + 1, closeStart).replace(/\r?\n$/, "");
  const bodyStart = afterClose;
  if (raw.trim() === "") {
    return { properties: { kind: "none" }, aliases: [], bodyStart };
  }
  if (raw.length > MAX_FRONT_MATTER_SIZE) {
    return { properties: { kind: "broken", raw }, aliases: [], bodyStart };
  }

  let parsed: unknown;
  try {
    parsed = load(raw, { schema: CORE_SCHEMA });
  } catch {
    return { properties: { kind: "broken", raw }, aliases: [], bodyStart };
  }

  if (parsed === null || parsed === undefined) {
    return { properties: { kind: "none" }, aliases: [], bodyStart };
  }
  if (!isPlainObject(parsed) || !withinValueBudget(parsed, { left: MAX_FRONT_MATTER_VALUES })) {
    return { properties: { kind: "broken", raw }, aliases: [], bodyStart };
  }

  const entries: ObsidianPropertyEntry[] = Object.entries(parsed).map(([key, value]) => ({
    key,
    value: toPropertyValue(value),
  }));
  return {
    properties: entries.length > 0 ? { kind: "parsed", entries } : { kind: "none" },
    aliases: extractAliases(parsed),
    bodyStart,
  };
}
