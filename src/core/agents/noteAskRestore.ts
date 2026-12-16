import type { Logger } from "../adapters";
import {
  AGENT_CLIENT_IDS,
  type AgentClientId,
  type NoteRequestPurpose,
  type NoteTurnLimit,
  type NoteTurnProblem,
  type NoteTurnRequestPayload,
  type RestoreDiscardedResult,
} from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Database } from "../storage";
import { parseSelectionQuote } from "./noteAskComposed";
import { parseRestoredRequestPayload, serializeRequestPayload } from "./noteAskPayload";
import { parseNoteRequestPurpose, serializeNoteRequestPurpose } from "./noteAskPurpose";
import type { NoteTurnRestoreInput } from "./noteAskRestoreTypes";

export type { NoteTurnRestoreInput };

const CONTROL = /[\p{Cc}\p{Cf}]/u;
const MAX_TITLE = 500;
const MAX_AGENT = 200;
const MAX_SMALL = 100;

const NOTE_TURN_PROBLEMS = {
  "signed-out": true,
  "too-old": true,
  "no-answer": true,
  "plan-limit": true,
  billing: true,
  timeout: true,
  stalled: true,
  compaction: true,
  "no-marks": true,
  isolation: true,
  access: true,
  "beyond-reach": true,
  "local-mode": true,
  "taken-back": true,
  outside: true,
  unreadable: true,
  service: true,
  refused: true,
  "too-much": true,
  "tools-unavailable": true,
  "bad-config": true,
  missing: true,
  unreachable: true,
  failed: true,
  "read-only": true,
  update: true,
  "no-reply": true,
  "background-stopped": true,
  "unsafe-settings": true,
  "standing-server": true,
  "restricted-mode": true,
  folder: true,
  unmoved: true,
  "unusable-path": true,
  "too-long": true,
  "app-closed": true,
  "kept-yours": true,
  "files-unavailable": true,
  "newer-version": true,
  "writing-in-reply": true,
  "too-much-for-program": true,
  "fix-too-much-for-program": true,
} as const satisfies Record<NoteTurnProblem, true>;

const CLIENT_SET: ReadonlySet<string> = new Set(AGENT_CLIENT_IDS);

function optionalBoundedString(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || CONTROL.test(value)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new InvalidInputError({ key: "error.agent.askRequest" });
  return trimmed === "" ? undefined : trimmed;
}

function parseProblem(value: unknown): NoteTurnProblem | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !Object.hasOwn(NOTE_TURN_PROBLEMS, value)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value as NoteTurnProblem;
}

function parseClient(value: unknown): AgentClientId | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !CLIENT_SET.has(value)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value as AgentClientId;
}

function parseLimit(value: unknown): NoteTurnLimit | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const kind = value.kind;
  if (kind !== undefined && kind !== "plan" && kind !== "key") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const resetsAt = optionalBoundedString(value.resetsAt, MAX_SMALL);
  if (kind === undefined && resetsAt === undefined) return undefined;
  return { ...(kind !== undefined && { kind }), ...(resetsAt !== undefined && { resetsAt }) };
}

function parseVersions(value: unknown): { found: string; lowest: string } | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof value.found !== "string" || typeof value.lowest !== "string") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  if (
    CONTROL.test(value.found) ||
    CONTROL.test(value.lowest) ||
    value.found.length > MAX_SMALL ||
    value.lowest.length > MAX_SMALL
  ) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return { found: value.found, lowest: value.lowest };
}

export interface ParsedRestoreTurnInput {
  request: string;
  quote: string;
  purpose: NoteRequestPurpose | undefined;
  payload: NoteTurnRequestPayload | undefined;
  mindTitle: string | undefined;
  problem: NoteTurnProblem | null;
  problemDetailJson: string | null;
}

/**
 * Validates the single restore object (or legacy plain request string) passed to
 * `restoreDiscardedInNote` (#3815, #822), checking every field like `askInNote`.
 */
export function parseRestoreTurnInput(
  value: unknown,
  limits: { maxTypedWords: number; maxQuote: number },
): ParsedRestoreTurnInput {
  if (typeof value === "string") {
    const request = value.trim();
    if (request === "") throw new InvalidInputError({ key: "error.agent.askRequest" });
    return {
      request,
      quote: "",
      purpose: undefined,
      payload: undefined,
      mindTitle: undefined,
      problem: null,
      problemDetailJson: null,
    };
  }
  if (!isRecord(value) || typeof value.request !== "string") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const request = value.request.trim();
  if (request === "") throw new InvalidInputError({ key: "error.agent.askRequest" });
  const payload = parseRestoredRequestPayload(value.payload, limits.maxTypedWords);
  let quote = "";
  if (value.quote !== undefined) {
    if (payload?.composed?.kind === "card-followup") {
      if (typeof value.quote !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      quote = value.quote.trim();
    } else {
      quote = parseSelectionQuote(value.quote, limits.maxQuote);
    }
  }
  const purpose = parseNoteRequestPurpose(value.purpose);
  const mindTitle = optionalBoundedString(value.mindTitle, MAX_TITLE);
  const problem = parseProblem(value.problem);
  const agent = optionalBoundedString(value.agent, MAX_AGENT);
  const client = parseClient(value.client);
  const limit = parseLimit(value.limit);
  const versions = parseVersions(value.versions);
  const detail = {
    ...(agent !== undefined && { agent }),
    ...(client !== undefined && { client }),
    ...(limit !== undefined && { limit }),
    ...(versions !== undefined && { versions }),
  };
  const problemDetailJson = Object.keys(detail).length > 0 ? JSON.stringify(detail) : null;
  return { request, quote, purpose, payload, mindTitle, problem, problemDetailJson };
}

/** Restores a soft-deleted Not sent turn row in place for Undo (#3815, #822). */
export function restoreDiscardedTurn(
  deps: {
    db: Database;
    log: Logger;
    now(): string;
    titleOf(mindId: string): string;
    pairingIdOf(conversationId: string): string | null;
    checkBound(
      pairingId: string,
      mindId: string,
      conversationId: string,
      text: string,
      quote: string,
      fixAll: boolean,
    ): void;
    changed?(conversationId: string): void;
    maxTypedWords: number;
    maxQuote: number;
  },
  input: { conversationId: string; turnId: string; restore: unknown },
): RestoreDiscardedResult {
  const { conversationId, turnId, restore } = input;
  const parsed = parseRestoreTurnInput(restore, {
    maxTypedWords: deps.maxTypedWords,
    maxQuote: deps.maxQuote,
  });
  const pairingId = deps.pairingIdOf(conversationId);
  if (pairingId === null) return "gone";
  const row = deps.db.get<{ mind_id: string; outcome: string; deleted_at: string | null }>(
    `SELECT mind_id, outcome, deleted_at FROM own_ai_turns
     WHERE id = ? AND conversation_id = ?`,
    [turnId, conversationId],
  );
  if (!row) return "gone";
  if (row.deleted_at === null) return "already-restored";
  if (row.outcome !== "unsent") return "gone";
  deps.checkBound(
    pairingId,
    row.mind_id,
    conversationId,
    parsed.request,
    parsed.quote,
    parsed.payload?.fix !== undefined && parsed.payload.fix.sentences.length > 1,
  );
  const at = deps.now();
  try {
    deps.db.run(
      `UPDATE own_ai_turns
       SET request = ?, selection = ?, purpose = ?, request_payload = ?,
           mind_title = ?, problem = ?, problem_detail = ?,
           deleted_at = NULL, updated_at = ?
       WHERE id = ? AND conversation_id = ? AND outcome = 'unsent' AND deleted_at IS NOT NULL`,
      [
        parsed.request,
        parsed.quote,
        serializeNoteRequestPurpose(parsed.purpose),
        serializeRequestPayload(parsed.payload),
        parsed.mindTitle ?? deps.titleOf(row.mind_id),
        parsed.problem,
        parsed.problemDetailJson,
        at,
        turnId,
        conversationId,
      ],
    );
  } catch (error) {
    deps.log.warn("agents.ownAiConversation.notRestored", {
      turnId,
      error: error instanceof Error ? error.name : "unknown",
    });
    throw error;
  }
  deps.changed?.(conversationId);
  return "restored";
}
