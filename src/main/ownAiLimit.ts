import type { OwnAiFailure, OwnAiLimit } from "../core/adapters";

const KEY_HINT = /\bapi[\s-]?key\b|credit balance|insufficient_quota|billing/i;
const PLAN_HINT = /\b(plan|subscription|session|weekly|5-?hour|five-?hour|pro|max|plus)\b/i;
const PLAN_LIMIT_TEXT =
  /\b(?:hit your limit|usage[\s-]?limit|rate[\s-]?limit|limit reached|too many requests|429)\b/i;
const ISO_IN_TEXT = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})\b/;

/** Classifies a Claude Code error result when no structured `api_retry` / `assistant.error` preceded it (#4278). */
export function endedFailureOf(
  result: Record<string, unknown>,
  replyText: string,
  limitInfo?: OwnAiLimit,
): OwnAiFailure | null {
  if (result.terminal_reason === "prompt_too_long") return "too-long";
  if (result.is_error === true) {
    if (limitInfo !== undefined) return "plan-limit";
    const text = `${replyText} ${typeof result.error === "string" ? result.error : ""}`;
    if (PLAN_LIMIT_TEXT.test(text)) return "plan-limit";
  }
  return null;
}

function parseResetValue(
  value: unknown,
  nowMs: number,
  relative: "seconds" | "ms" | null,
): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    if (relative === "seconds") return new Date(nowMs + value * 1000).toISOString();
    if (relative === "ms") return new Date(nowMs + value).toISOString();
    if (value >= 1e12) return new Date(value).toISOString();
    if (value >= 1e9) return new Date(value * 1000).toISOString();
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

function kindFromText(text: string): "plan" | "key" | undefined {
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
      const embedded = source.match(ISO_IN_TEXT)?.[0];
      if (embedded) {
        const parsed = Date.parse(embedded);
        if (!Number.isNaN(parsed)) out.resetsAt = new Date(parsed).toISOString();
      }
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
