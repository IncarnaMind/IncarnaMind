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
import { parseRestoredRequestPayload, serializeRequestPayload } from "./noteAskPayload";
import { parseNoteRequestPurpose, serializeNoteRequestPurpose } from "./noteAskPurpose";
import type { NoteTurnRestoreInput } from "./noteAskRestoreTypes";

export type { NoteTurnRestoreInput };

const CONTROL_CC = /\p{Cc}/u;
const MAX_AGENT = 200;
const MAX_SMALL = 100;

const NOTE_TURN_PROBLEMS = {
  "signed-out": true,
  "too-old": true,
  "no-answer": true,
  "plan-limit": true,
  billing: true,
  "org-plan-off": true,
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
  offline: true,
  certificate: true,
  safety: true,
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
  "document-not-shared": true,
  "quote-unverifiable": true,
  declined: true,
  "settings-invalid": true,
  "settings-unreadable": true,
  "git-bash": true,
} as const satisfies Record<NoteTurnProblem, true>;

const CLIENT_SET: ReadonlySet<string> = new Set(AGENT_CLIENT_IDS);

function warnBadField(log: Logger | undefined, field: string): void {
  log?.warn("agents.ownAiConversation.badRestoreField", { field });
}

function optionalMindTitle(value: unknown, log?: Logger): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    warnBadField(log, "mindTitle");
    return undefined;
  }
  return value.trim() === "" ? undefined : value;
}

function optionalBoundedString(
  value: unknown,
  max: number,
  field: string,
  log?: Logger,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || CONTROL_CC.test(value)) {
    warnBadField(log, field);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    warnBadField(log, field);
    return undefined;
  }
  return trimmed === "" ? undefined : trimmed;
}

function optionalPurpose(value: unknown, log?: Logger): NoteRequestPurpose | undefined {
  if (value === undefined) return undefined;
  try {
    return parseNoteRequestPurpose(value);
  } catch {
    warnBadField(log, "purpose");
    return undefined;
  }
}

function optionalProblem(value: unknown, log?: Logger): NoteTurnProblem | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !Object.hasOwn(NOTE_TURN_PROBLEMS, value)) {
    warnBadField(log, "problem");
    return null;
  }
  return value as NoteTurnProblem;
}

function optionalClient(value: unknown, log?: Logger): AgentClientId | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !CLIENT_SET.has(value)) {
    warnBadField(log, "client");
    return undefined;
  }
  return value as AgentClientId;
}

function optionalLimit(value: unknown, log?: Logger): NoteTurnLimit | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    warnBadField(log, "limit");
    return undefined;
  }
  const kind = value.kind;
  if (kind !== undefined && kind !== "plan" && kind !== "key") {
    warnBadField(log, "limit");
    return undefined;
  }
  if (
    value.resetsAt !== undefined &&
    (typeof value.resetsAt !== "string" ||
      CONTROL_CC.test(value.resetsAt) ||
      value.resetsAt.trim().length > MAX_SMALL)
  ) {
    warnBadField(log, "limit");
    return undefined;
  }
  const resetsAt =
    typeof value.resetsAt === "string" && value.resetsAt.trim() !== ""
      ? value.resetsAt.trim()
      : undefined;
  if (kind === undefined && resetsAt === undefined) return undefined;
  return { ...(kind !== undefined && { kind }), ...(resetsAt !== undefined && { resetsAt }) };
}

function optionalVersions(
  value: unknown,
  log?: Logger,
): { found: string; lowest: string } | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    typeof value.found !== "string" ||
    typeof value.lowest !== "string" ||
    CONTROL_CC.test(value.found) ||
    CONTROL_CC.test(value.lowest) ||
    value.found.length > MAX_SMALL ||
    value.lowest.length > MAX_SMALL
  ) {
    warnBadField(log, "versions");
    return undefined;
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
 * `restoreDiscardedInNote` (#3815, #822). Only a missing/wrong-typed request, quote, or payload
 * refuses; invalid optional metadata warns and falls back so Undo never drops the User's words.
 */
export function parseRestoreTurnInput(value: unknown, log?: Logger): ParsedRestoreTurnInput {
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
  const payload = parseRestoredRequestPayload(value.payload, Number.POSITIVE_INFINITY);
  let quote = "";
  if (value.quote !== undefined) {
    if (typeof value.quote !== "string") {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    quote = value.quote.trim();
  }
  const purpose = optionalPurpose(value.purpose, log);
  const mindTitle = optionalMindTitle(value.mindTitle, log);
  const problem = optionalProblem(value.problem, log);
  const agent = optionalBoundedString(value.agent, MAX_AGENT, "agent", log);
  const client = optionalClient(value.client, log);
  const limit = optionalLimit(value.limit, log);
  const versions = optionalVersions(value.versions, log);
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
    changed?(conversationId: string): void;
  },
  input: { conversationId: string; turnId: string; restore: unknown },
): RestoreDiscardedResult {
  const { conversationId, turnId, restore } = input;
  const parsed = parseRestoreTurnInput(restore, deps.log);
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
