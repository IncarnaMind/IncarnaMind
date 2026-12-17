import type { Logger } from "../adapters";
import type {
  AgentClientId,
  AgentPairing,
  NoteQuoteCheck,
  NoteRequestStart,
  NoteTurnProblem,
} from "../api";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
import { payloadFieldsOf } from "./noteAskPayload";

/** Maps a quote refusal into its persisted `NoteTurnProblem`, or null. */
export function quoteRefusalProblem(error: unknown): NoteTurnProblem | null {
  if (
    error instanceof InvalidInputError &&
    error.wording?.key === "error.noteAsk.documentNotShared"
  ) {
    return "document-not-shared";
  }
  if (
    error instanceof InvalidInputError &&
    error.wording?.key === "error.noteAsk.quoteUnverifiable"
  ) {
    return "quote-unverifiable";
  }
  return null;
}

/** Maps a host-bound or quote-sharing refusal into its persisted `NoteTurnProblem`, or null. */
export function oversizedTurnProblem(error: unknown): NoteTurnProblem | null {
  const quoteProblem = quoteRefusalProblem(error);
  if (quoteProblem !== null) return quoteProblem;
  if (!(error instanceof InvalidInputError)) return null;
  if (error.wording?.key === "error.noteAsk.fixAllTooMuchForProgram") {
    return "fix-too-much-for-program";
  }
  if (error.wording?.key === "error.noteAsk.tooMuchForProgram") {
    return "too-much-for-program";
  }
  return null;
}

/** Reads any `quoteCheck` carried by an existing `unsent` row when resending by `replacingTurnId`. */
export function storedQuoteCheckOf(
  db: Database,
  turnId: string,
  maxTypedWords: number,
  log?: Logger,
): NoteQuoteCheck | undefined {
  const row = db.get<{ request: string; request_payload: string | null }>(
    `SELECT request, request_payload FROM own_ai_turns
     WHERE id = ? AND outcome = 'unsent' AND deleted_at IS NULL`,
    [turnId],
  );
  if (!row) return undefined;
  return payloadFieldsOf(row.request_payload, maxTypedWords, log, row.request, turnId).quoteCheck;
}

/** Marks one oversized or unshared queued/working turn as `unsent` with its problem, keeping words and payload intact. */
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
 * Formats/checks a queued (held or carried) turn against the program's host request bound and
 * live Document sharing. On refusal, marks only this turn `unsent` with its problem so the caller
 * can advance to the next queued turn; rethrows all other errors (#822).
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

/**
 * Records a quote refusal on `askInNote` without starting the AI (#822): updates an
 * existing `Not sent` turn in place when `replacingTurnId` matches, else inserts one `unsent` row.
 */
export function refuseQuoteAsk(
  deps: {
    db: Database;
    now(): string;
    newId(): string;
    titleOf(mindId: string): string;
    touchNote(conversationId: string, mindId: string, mindTitle: string, at: string): void;
    changed?(conversationId: string): void;
  },
  input: {
    error: unknown;
    pairing: AgentPairing;
    agent: string;
    client?: AgentClientId;
    conversationId: string;
    mindId: string;
    request: string;
    selection: string;
    purposeJson: string | null;
    requestPayloadJson: string | null;
    replacingTurnId?: string;
  },
): NoteRequestStart | null {
  const problem = quoteRefusalProblem(input.error);
  if (problem === null) return null;
  const detail = JSON.stringify({
    agent: input.agent,
    ...(input.client && { client: input.client }),
  });
  const at = deps.now();
  if (input.replacingTurnId !== undefined) {
    const updated = deps.db.all<{ id: string }>(
      `UPDATE own_ai_turns
       SET problem = ?, problem_detail = ?, updated_at = ?
       WHERE id = ? AND conversation_id = ? AND outcome = 'unsent' AND deleted_at IS NULL
       RETURNING id`,
      [problem, detail, at, input.replacingTurnId, input.conversationId],
    );
    if (updated.length > 0) {
      deps.changed?.(input.conversationId);
      return {
        kind: "problem",
        pairing: input.pairing,
        problem,
        conversationId: input.conversationId,
        turnId: input.replacingTurnId,
      };
    }
  }
  const turnId = deps.newId();
  const noteTitle = deps.titleOf(input.mindId);
  deps.db.transaction(() => {
    deps.db.run(
      `INSERT INTO own_ai_turns
         (id, conversation_id, mind_id, mind_title, request, selection, purpose, request_payload, outcome, problem, problem_detail, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unsent', ?, ?, ?, ?)`,
      [
        turnId,
        input.conversationId,
        input.mindId,
        noteTitle,
        input.request,
        input.selection,
        input.purposeJson,
        input.requestPayloadJson,
        problem,
        detail,
        at,
        at,
      ],
    );
    deps.touchNote(input.conversationId, input.mindId, noteTitle, at);
  });
  deps.changed?.(input.conversationId);
  return {
    kind: "problem",
    pairing: input.pairing,
    problem,
    conversationId: input.conversationId,
    turnId,
  };
}
