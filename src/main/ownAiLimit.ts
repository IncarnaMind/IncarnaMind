import type { OwnAiLimit } from "../core/adapters";

const KEY_HINT = /\bapi[\s-]?key\b|credit balance|insufficient_quota|billing/i;
const PLAN_HINT = /\b(plan|subscription|session|weekly|5-?hour|five-?hour|pro|max|plus)\b/i;
const RESETS_IN = /\bresets in (?=\d)(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i;
/** Codex says this of a ChatGPT plan alone: an API key's quota has another sentence (0.170.0). */
const CODEX_PLAN_LIMIT = /\byou['’]ve hit your usage limit\b/i;
/** As Codex 0.170.0 writes it, in this computer's own time: the time alone when it is today. */
const CODEX_RETRY_AT =
  /\btry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP]M)\b/i;
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const ISO_IN_TEXT = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})\b/;

/** A program may name a time no date can hold. */
const isoAt = (ms: number): string | undefined => {
  const at = new Date(ms);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
};

function parseResetValue(
  value: unknown,
  nowMs: number,
  relative: "seconds" | "ms" | null,
): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    if (relative === "seconds") return isoAt(nowMs + value * 1000);
    if (relative === "ms") return isoAt(nowMs + value);
    if (value >= 1e12) return isoAt(value);
    if (value >= 1e9) return isoAt(value * 1000);
    return undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return parseResetValue(Number(trimmed), nowMs, relative);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  const embedded = trimmed.match(ISO_IN_TEXT)?.[0];
  if (embedded) {
    const parsedEmbedded = Date.parse(embedded);
    if (!Number.isNaN(parsedEmbedded)) return new Date(parsedEmbedded).toISOString();
  }
  return undefined;
}

function resetFromText(text: string, nowMs: number): string | undefined {
  const iso = text.match(ISO_IN_TEXT)?.[0];
  if (iso && !Number.isNaN(Date.parse(iso))) return new Date(iso).toISOString();
  const left = text.match(RESETS_IN);
  if (left) {
    const [days = 0, hours = 0, minutes = 0, seconds = 0] = left
      .slice(1)
      .map((part) => Number(part ?? 0));
    const ms = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
    return ms > 0 ? isoAt(nowMs + ms) : undefined;
  }
  const retry = CODEX_PLAN_LIMIT.test(text) ? text.match(CODEX_RETRY_AT) : null;
  if (!retry) return undefined;
  const [, month, day, year, hour, minute, half] = retry;
  const now = new Date(nowMs);
  const at = new Date(
    year ? Number(year) : now.getFullYear(),
    month ? MONTHS.indexOf(month.toLowerCase()) : now.getMonth(),
    day ? Number(day) : now.getDate(),
    (Number(hour) % 12) + (half?.toUpperCase() === "PM" ? 12 : 0),
    Number(minute),
  );
  return at.getTime() > nowMs ? at.toISOString() : undefined;
}

/** Whether Codex's own sentence says the User's plan has reached its limit. */
export const codexPlanLimitSaid = (text: string): boolean => CODEX_PLAN_LIMIT.test(text);

function kindFromText(text: string): "plan" | "key" | undefined {
  if (CODEX_PLAN_LIMIT.test(text)) return "plan";
  const key = KEY_HINT.test(text);
  const plan = PLAN_HINT.test(text);
  if (key && !plan) return "key";
  if (plan && !key) return "plan";
  return undefined;
}

function collect(
  source: unknown,
  nowMs: number,
  out: { kind?: "plan" | "key"; resetsAt?: string },
  depth = 0,
): void {
  if (source === null || source === undefined || depth > 5) return;
  if (typeof source === "string") {
    if (!out.kind) {
      const inferred = kindFromText(source);
      if (inferred) out.kind = inferred;
    }
    if (!out.resetsAt) {
      const resetsAt = resetFromText(source, nowMs);
      if (resetsAt) out.resetsAt = resetsAt;
    }
    return;
  }
  if (Array.isArray(source)) {
    for (const item of source) collect(item, nowMs, out, depth + 1);
    return;
  }
  if (typeof source !== "object") return;
  const record = source as Record<string, unknown>;

  if (!out.kind) {
    const explicit = record.limit_kind ?? record.limitKind;
    if (explicit === "plan" || explicit === "key") out.kind = explicit;
    else if (
      typeof record.rate_limit_type === "string" ||
      typeof record.rateLimitType === "string"
    ) {
      out.kind = "plan";
    }
  }
  if (!out.resetsAt) {
    const absolute =
      record.resets_at ?? record.resetsAt ?? record.reset_at ?? record.resetAt ?? record.resetTime;
    const parsedAbsolute = parseResetValue(absolute, nowMs, null);
    if (parsedAbsolute) {
      out.resetsAt = parsedAbsolute;
    } else {
      const retrySec = record.retry_after ?? record.retryAfter;
      const retryMs = record.retry_after_ms ?? record.retryAfterMs;
      const parsedRetry =
        parseResetValue(retrySec, nowMs, "seconds") ?? parseResetValue(retryMs, nowMs, "ms");
      if (parsedRetry) out.resetsAt = parsedRetry;
    }
  }

  for (const key of [
    "rate_limit_info",
    "rateLimitInfo",
    "rate_limit",
    "rateLimit",
    "additional_details",
    "additionalDetails",
    "error",
    "data",
    "message",
    "result",
    "errors",
  ]) {
    if (key in record) collect(record[key], nowMs, out, depth + 1);
  }
}

/**
 * Extracts structured limit details (whether a plan or API key ran out, and when it resets) from
 * CLI stream or RPC payloads when the program provides them. Returns undefined when neither is found.
 */
export function extractOwnAiLimit(
  sources: readonly unknown[],
  now = new Date(),
): OwnAiLimit | undefined {
  const out: { kind?: "plan" | "key"; resetsAt?: string } = {};
  const nowMs = now.getTime();
  for (const source of sources) collect(source, nowMs, out);
  if (out.kind === undefined && out.resetsAt === undefined) return undefined;
  return {
    ...(out.kind !== undefined && { kind: out.kind }),
    ...(out.resetsAt !== undefined && { resetsAt: out.resetsAt }),
  };
}

export function mergeOwnAiLimit(
  previous: OwnAiLimit | undefined,
  next: OwnAiLimit | undefined,
): OwnAiLimit | undefined {
  if (!previous) return next;
  if (!next) return previous;
  return {
    ...(previous.kind !== undefined && { kind: previous.kind }),
    ...(next.kind !== undefined && { kind: next.kind }),
    ...(previous.resetsAt !== undefined && { resetsAt: previous.resetsAt }),
    ...(next.resetsAt !== undefined && { resetsAt: next.resetsAt }),
  };
}
