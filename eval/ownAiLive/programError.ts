/**
 * Shared program-error detection for `eval/ownAiLive` runners (`profile.ts`, `everyday`,
 * `largeLibrary`) (#4392).
 *
 * Ensures a turn that fails on the wire, ends with a non-`end_turn` stop reason, or returns a
 * CLI/service error banner scores as failed with its error text rather than "0 facts, no errors".
 */
import { antigravityReplyError } from "../../src/main/antigravityAcp";
import type { WireEvent } from "./stretches";

export interface ProgramErrorSignal {
  readonly source: "wire-frame" | "stop-reason" | "reply-form";
  readonly message: string;
  readonly stopReason?: string;
}

const MAX_ERROR_MESSAGE_CHARS = 200;

function collapseErrorText(raw: string): string {
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (singleLine.length <= MAX_ERROR_MESSAGE_CHARS) return singleLine;
  return `${singleLine.slice(0, MAX_ERROR_MESSAGE_CHARS - 3).trimEnd()}...`;
}

/** Extracts a concise single-line message from a JSON-RPC error object, Error, or string. */
export function formatWireErrorObject(error: unknown): string {
  if (typeof error === "string") return collapseErrorText(error);
  if (error instanceof Error) return collapseErrorText(error.message);
  if (!error || typeof error !== "object") return "";
  const rec = error as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof rec.message === "string" && rec.message.trim()) {
    parts.push(rec.message.trim());
  }
  const data =
    rec.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : null;
  const detail =
    typeof data?.details === "string"
      ? data.details.trim()
      : typeof data?.message === "string"
        ? data.message.trim()
        : typeof rec.details === "string"
          ? rec.details.trim()
          : "";
  if (detail && !parts.some((p) => p.includes(detail))) {
    parts.push(detail);
  }
  if (parts.length === 0 && rec.error !== undefined) {
    const nested = formatWireErrorObject(rec.error);
    if (nested) parts.push(nested);
  }
  if (parts.length === 0 && typeof rec.code === "number") {
    parts.push(`code ${rec.code}`);
  }
  return collapseErrorText(parts.join(": "));
}

const REPLY_ERROR_PREFIX_RE =
  /^(?:(?:API\s+Error|Error|Fatal\s+error|Request\s+failed|Agent\s+terminated\s+due\s+to\s+error)\s*[:：]\s*\S|(?:\[ERROR\]|ERROR\s*[:：])\s*\S)/i;

/**
 * Fallback detector for programs that emit an upstream service error as plain text followed by a
 * normal `end_turn` (as Antigravity CLI does for quota/service errors). Checks structural error
 * forms only (warning banner, leading error header, or raw JSON error envelope), never a model's
 * prose wording.
 */
export function detectReplyFormError(reply: string, programId?: string): ProgramErrorSignal | null {
  const trimmed = reply.trim();
  if (!trimmed) return null;

  if (programId === "antigravity" || trimmed.startsWith("⚠")) {
    const agyErr = antigravityReplyError(trimmed);
    if (agyErr) {
      return { source: "reply-form", message: collapseErrorText(agyErr.message) };
    }
  }

  // Raw JSON error envelope as the entire reply (e.g. {"error":{"code":400,"message":"..."}}).
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && "error" in parsed) {
        const errField = (parsed as Record<string, unknown>).error;
        if (errField && (typeof errField === "string" || typeof errField === "object")) {
          const msg = formatWireErrorObject(errField);
          if (msg) return { source: "reply-form", message: msg };
        }
      }
    } catch {
      // Not valid JSON.
    }
  }

  // Concise standalone CLI warning/error banner (never a multi-section document).
  if (trimmed.length <= 1500 && !/^#{1,3}\s/m.test(trimmed)) {
    if (/^⚠\s+\S/.test(trimmed) || REPLY_ERROR_PREFIX_RE.test(trimmed)) {
      return { source: "reply-form", message: collapseErrorText(trimmed) };
    }
  }

  return null;
}

const firstNonEmpty = (...values: (string | null | undefined)[]): string => {
  for (const val of values) {
    if (typeof val === "string" && val.trim()) return collapseErrorText(val);
  }
  return "";
};

/**
 * Detects whether a turn ended with the program reporting an error rather than an answer.
 * Checks wire signals first (JSON-RPC error frame, error update frame, Claude/Codex error result,
 * non-`end_turn` ACP `stopReason`) and falls back to structural reply-form detection only when the
 * wire reported normal completion.
 */
export function detectWireProgramError(input: {
  readonly wireEvents: readonly WireEvent[];
  readonly reply?: string;
  readonly programId?: string;
  readonly promptResult?: Record<string, unknown> | null;
}): ProgramErrorSignal | null {
  const reply = input.reply ?? "";

  if (input.promptResult) {
    const res = input.promptResult;
    if (res.isError === true || res.is_error === true || res.error !== undefined) {
      const msg = firstNonEmpty(
        formatWireErrorObject(res.error ?? res.message),
        reply,
        "wire error result",
      );
      return { source: "wire-frame", message: msg };
    }
    const stopReason = typeof res.stopReason === "string" ? res.stopReason.trim() : "";
    if (stopReason && stopReason !== "end_turn") {
      const msg = firstNonEmpty(reply, `stopReason=${stopReason}`);
      return { source: "stop-reason", stopReason, message: msg };
    }
  }

  // Inspect wire events (covers both Note and standalone arms). Ignore recoverable probe errors
  // like `response:session/set_model` or `response:session/load`.
  const FATAL_RESPONSE_KINDS = new Set([
    "response:session/prompt",
    "response:session/new",
    "response:initialize",
  ]);
  for (const ev of input.wireEvents) {
    if (
      ev.isError === true &&
      ev.kind !== "tool_call" &&
      ev.kind !== "tool_call_update" &&
      ev.kind !== "claude.toolResult" &&
      ev.kind !== "codex.toolResult" &&
      (!ev.kind.startsWith("response:") || FATAL_RESPONSE_KINDS.has(ev.kind))
    ) {
      const msg = firstNonEmpty(ev.errorMessage, reply, ev.subtype, ev.kind);
      return { source: "wire-frame", message: msg };
    }
    if (ev.kind === "claude.result" && typeof ev.subtype === "string" && ev.subtype !== "success") {
      const msg = firstNonEmpty(ev.errorMessage, reply, ev.subtype);
      return { source: "wire-frame", message: msg };
    }
  }

  for (const ev of input.wireEvents) {
    if (ev.kind === "response:session/prompt") {
      const stopReason = typeof ev.stopReason === "string" ? ev.stopReason.trim() : "";
      if (stopReason && stopReason !== "end_turn") {
        const msg = firstNonEmpty(ev.errorMessage, reply, `stopReason=${stopReason}`);
        return { source: "stop-reason", stopReason, message: msg };
      }
    }
  }

  return detectReplyFormError(reply, input.programId);
}

/** Formats a detected program error concisely for the report's Errors column. */
export function formatProgramError(signal: ProgramErrorSignal): string {
  if (signal.source === "stop-reason" && signal.stopReason) {
    if (signal.message && signal.message !== `stopReason=${signal.stopReason}`) {
      return `program error (${signal.stopReason}): ${signal.message}`;
    }
    return `program error (${signal.stopReason})`;
  }
  return `program error: ${signal.message}`;
}
