import type { Logger } from "../adapters";
import type {
  AgentClientId,
  NoteComposedRequest,
  NoteFixRequest,
  NoteTurnProblem,
  NoteTurnRequestPayload,
} from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Database } from "../storage";
import { parseComposedRequest } from "./noteAskComposed";
import { parseFixRequest } from "./noteAskFix";

/** Keeps only the structured Fix / composed fields needed to resend a stored turn (#822). */
export function buildRequestPayload(input: {
  fix?: NoteFixRequest | null;
  composed?: NoteComposedRequest | null;
  fixAsk?: boolean;
}): NoteTurnRequestPayload | undefined {
  const fix = input.fix ?? undefined;
  const composed = fix ? undefined : (input.composed ?? undefined);
  const fixAsk = input.fixAsk === true ? true : undefined;
  if (!fix && !composed && !fixAsk) return undefined;
  return {
    ...(fix && { fix }),
    ...(composed && { composed }),
    ...(fixAsk && { fixAsk }),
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
  return buildRequestPayload({ fix, composed, fixAsk: value.fixAsk === true });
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
 * return undefined silently; corrupt JSON or invalid shapes log a warning and fall back to typed
 * words.
 */
export function parseStoredRequestPayload(
  raw: string | null | undefined,
  maxTypedWords: number,
  log?: Logger,
): NoteTurnRequestPayload | undefined {
  if (!raw) return undefined;
  try {
    const parsed = validatePayloadRecord(JSON.parse(raw), maxTypedWords);
    if (!parsed) {
      log?.warn("agents.ownAiConversation.badRequestPayload", { error: "empty" });
    }
    return parsed;
  } catch (error) {
    log?.warn("agents.ownAiConversation.badRequestPayload", {
      error: error instanceof Error ? error.name : "invalid",
    });
    return undefined;
  }
}

/** Hydrates optional `fix`, `composed`, and `fixAsk` turn fields from a stored `request_payload` column. */
export function payloadFieldsOf(
  raw: string | null | undefined,
  maxTypedWords: number,
  log?: Logger,
): NoteTurnRequestPayload {
  const payload = parseStoredRequestPayload(raw, maxTypedWords, log);
  if (!payload) return {};
  return {
    ...(payload.fix && { fix: payload.fix }),
    ...(payload.composed && { composed: payload.composed }),
    ...(payload.fixAsk && { fixAsk: true }),
  };
}

/** Maps a host-request-bound refusal into its persisted `NoteTurnProblem`, or null for other errors. */
export function oversizedTurnProblem(error: unknown): NoteTurnProblem | null {
  if (!(error instanceof InvalidInputError)) return null;
  if (error.wording?.key === "error.noteAsk.fixAllTooMuchForProgram") {
    return "fix-too-much-for-program";
  }
  if (error.wording?.key === "error.noteAsk.tooMuchForProgram") {
    return "too-much-for-program";
  }
  return null;
}

/** Marks one oversized queued/working turn as `unsent` with its sizing problem, leaving its words and payload intact. */
export function markTurnOversized(
  db: Database,
  log: Logger,
  input: {
    turnId: string;
    problem: NoteTurnProblem;
    agent: string;
    client?: AgentClientId;
    now: string;
  },
): boolean {
  const detail = JSON.stringify({
    agent: input.agent,
    ...(input.client && { client: input.client }),
  });
  try {
    db.run(
      `UPDATE own_ai_turns
       SET outcome = 'unsent', problem = ?, problem_detail = ?, updated_at = ?
       WHERE id = ? AND outcome IN ('waiting', 'working') AND deleted_at IS NULL`,
      [input.problem, detail, input.now, input.turnId],
    );
    return true;
  } catch (error) {
    log.warn("agents.ownAiConversation.unsentNotKept", {
      turnIds: input.turnId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
}

/**
 * Formats/checks a queued (held or carried) turn against the program's host request bound. On a
 * host-bound refusal, marks only this turn `unsent` with its sizing problem so the caller can
 * advance to the next queued turn; rethrows all other errors (#822).
 */
export function prepareOrRefuseQueuedTurn(deps: {
  db: Database;
  log: Logger;
  now(): string;
  agent: string;
  client?: AgentClientId;
  turnId: string;
  prepare(): string;
  onRefused(problem: NoteTurnProblem): void;
}): { ok: true; words: string } | { ok: false; kept: boolean } {
  try {
    return { ok: true, words: deps.prepare() };
  } catch (error) {
    const problem = oversizedTurnProblem(error);
    if (problem === null) throw error;
    const kept = markTurnOversized(deps.db, deps.log, {
      turnId: deps.turnId,
      problem,
      agent: deps.agent,
      ...(deps.client && { client: deps.client }),
      now: deps.now(),
    });
    if (kept) deps.onRefused(problem);
    return { ok: false, kept };
  }
}
