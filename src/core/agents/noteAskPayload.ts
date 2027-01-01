import type { Logger } from "../adapters";
import type {
  NoteComposedRequest,
  NoteFixRequest,
  NoteQuoteCheck,
  NoteReviseProposal,
  NoteTurnRequestPayload,
} from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { parseComposedRequest } from "./noteAskComposed";
import { parseAskedSentence, parseFixRequest } from "./noteAskFix";
import { parseReviseProposal } from "./reviseProposal";

const STORED_QUOTE_MARKERS = [
  "\n\nMy Documents say:",
  "\n\n我的文档写的是：",
  "\n\nThe new version says:",
  "\n\n新版本写的是：",
] as const;

/** Whether stored turn text carries app-generated Fix or update-citation Document quotes (#822). */
export function hasStoredDocumentQuoteText(text: string): boolean {
  return STORED_QUOTE_MARKERS.some((marker) => text.includes(marker));
}

/** Validates an optional `quoteCheck` payload on a Note request or stored turn (#822). */
export function parseQuoteCheck(value: unknown): NoteQuoteCheck | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  if (value.kind === "unverifiable") return { kind: "unverifiable" };
  if (value.kind === "document") {
    if (
      value.documentId !== undefined &&
      (typeof value.documentId !== "string" || value.documentId.trim() === "")
    ) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    if (
      value.sentences !== undefined &&
      (!Array.isArray(value.sentences) || value.sentences.length === 0)
    ) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    return {
      kind: "document",
      ...(typeof value.documentId === "string" && { documentId: value.documentId.trim() }),
      ...(Array.isArray(value.sentences) && { sentences: value.sentences.map(parseAskedSentence) }),
    };
  }
  if (value.kind === "fix") {
    if (!Array.isArray(value.sentences) || value.sentences.length === 0) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    return { kind: "fix", sentences: value.sentences.map(parseAskedSentence) };
  }
  throw new InvalidInputError({ key: "error.agent.askRequest" });
}

/** Keeps only the structured Fix / composed / revision / quote-check fields needed to resend (#822). */
export function buildRequestPayload(input: {
  fix?: NoteFixRequest | null;
  composed?: NoteComposedRequest | null;
  fixAsk?: boolean;
  reviseProposal?: NoteReviseProposal | null;
  quoteCheck?: NoteQuoteCheck | null;
}): NoteTurnRequestPayload | undefined {
  const fix = input.fix ?? undefined;
  const composed = fix ? undefined : (input.composed ?? undefined);
  const fixAsk = input.fixAsk === true ? true : undefined;
  const reviseProposal = input.reviseProposal ?? undefined;
  const quoteCheck = input.quoteCheck ?? undefined;
  if (!fix && !composed && !fixAsk && !reviseProposal && !quoteCheck) return undefined;
  return {
    ...(fix && { fix }),
    ...(composed && { composed }),
    ...(fixAsk && { fixAsk }),
    ...(reviseProposal && { reviseProposal }),
    ...(quoteCheck && { quoteCheck }),
  };
}

export function serializeRequestPayload(
  payload: NoteTurnRequestPayload | undefined,
): string | null {
  return payload ? JSON.stringify(payload) : null;
}

function validatePayloadRecord(
  value: unknown,
  maxTypedWords: number,
): NoteTurnRequestPayload | undefined {
  if (!isRecord(value)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const fix = parseFixRequest(value.fix);
  const composed =
    fix !== null ? null : (parseComposedRequest(value.composed, maxTypedWords)?.composed ?? null);
  if (value.fixAsk !== undefined && typeof value.fixAsk !== "boolean") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const reviseProposal = parseReviseProposal(value.reviseProposal);
  const quoteCheck = parseQuoteCheck(value.quoteCheck);
  return buildRequestPayload({
    fix,
    composed,
    fixAsk: value.fixAsk === true,
    reviseProposal,
    quoteCheck,
  });
}

/** Validates an optional payload passed to `restoreDiscardedInNote` (#822). */
export function parseRestoredRequestPayload(
  value: unknown,
  maxTypedWords: number,
): NoteTurnRequestPayload | undefined {
  if (value === undefined) return undefined;
  return validatePayloadRecord(value, maxTypedWords);
}

/**
 * Tolerantly parses `own_ai_turns.request_payload` (#822): missing/NULL rows (pre-migration 193)
 * return undefined silently; corrupt JSON or invalid shapes log a warning and return undefined.
 */
export function parseStoredRequestPayload(
  raw: string | null | undefined,
  maxTypedWords: number,
  log?: Logger,
  turnId?: string,
): NoteTurnRequestPayload | undefined {
  if (!raw) return undefined;
  try {
    const parsed = validatePayloadRecord(JSON.parse(raw), maxTypedWords);
    if (!parsed) {
      log?.warn("agents.ownAiConversation.badRequestPayload", { turnId, error: "empty" });
    }
    return parsed;
  } catch (error) {
    log?.warn("agents.ownAiConversation.badRequestPayload", {
      turnId,
      error: error instanceof Error ? error.name : "invalid",
    });
    return undefined;
  }
}

/**
 * Hydrates optional structured turn fields from a stored `request_payload` column (#822).
 * When a non-empty payload is damaged or a pre-193 row carries app-generated Document quotes,
 * attaches `quoteCheck: { kind: "unverifiable" }` so resending never leaks unchecked quotes.
 */
export function payloadFieldsOf(
  raw: string | null | undefined,
  maxTypedWords: number,
  log?: Logger,
  storedRequest?: string,
  turnId?: string,
): NoteTurnRequestPayload {
  if (!raw) {
    return storedRequest !== undefined && hasStoredDocumentQuoteText(storedRequest)
      ? { quoteCheck: { kind: "unverifiable" } }
      : {};
  }
  const payload = parseStoredRequestPayload(raw, maxTypedWords, log, turnId);
  if (!payload) return { quoteCheck: { kind: "unverifiable" } };
  return {
    ...(payload.fix && { fix: payload.fix }),
    ...(payload.composed && { composed: payload.composed }),
    ...(payload.fixAsk && { fixAsk: true }),
    ...(payload.reviseProposal && { reviseProposal: payload.reviseProposal }),
    ...(payload.quoteCheck && { quoteCheck: payload.quoteCheck }),
  };
}
