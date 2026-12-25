import type { Logger } from "../adapters";
import type {
  NoteCitation,
  NoteStep,
  NoteTurn,
  NoteTurnChange,
  NoteTurnProblem,
  NoteTurnReading,
} from "../api";
import { isRecord, TranslatableError } from "../errors";
import type { Database } from "../storage";
import { persistedStepsOf } from "./persistedSteps";
import type { ReadVersion } from "./readCoverage";

export interface FinishedTurnRecord {
  steps: readonly NoteStep[];
  workedMs: number;
  reading: NoteTurnReading | null;
  readVersions: readonly ReadVersion[];
  compacted: boolean;
}

export interface FinishedTurnInput {
  outcome: NoteTurn["outcome"];
  problem: NoteTurnProblem | null;
  problemDetailJson: string | null;
  resultMetaJson: string | null;
  seenAt: string | null;
  reply: string;
  replyCitations: readonly NoteCitation[];
  mode: string | null;
  turnModel: string | null;
  changedCount: number;
  noteChanges: readonly NoteTurnChange[];
  endedAtAsk: boolean;
  runRecord?: FinishedTurnRecord;
  now: string;
}

export function parseNoteChanges(raw: string, log?: Logger): NoteTurnChange[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((each): NoteTurnChange[] => {
      if (!isRecord(each) || typeof each.mindId !== "string" || each.mindId === "") return [];
      const requests = Array.isArray(each.requests)
        ? each.requests.filter((id): id is string => typeof id === "string" && id !== "")
        : [];
      const waitingRequests = Array.isArray(each.waitingRequests)
        ? each.waitingRequests.filter((id): id is string => typeof id === "string" && id !== "")
        : undefined;
      const accepted =
        typeof each.accepted === "number" && each.accepted > 0 ? each.accepted : undefined;
      const blockIds = Array.isArray(each.blockIds)
        ? each.blockIds.filter((id): id is string => typeof id === "string" && id !== "")
        : [];
      return [
        {
          mindId: each.mindId,
          title: typeof each.title === "string" ? each.title : "",
          ...(each.created === true && { created: true as const }),
          ...(each.filled === true && { filled: true as const }),
          changed: typeof each.changed === "number" && each.changed > 0 ? each.changed : 0,
          added: typeof each.added === "number" && each.added > 0 ? each.added : 0,
          removed: typeof each.removed === "number" && each.removed > 0 ? each.removed : 0,
          tablesAdded:
            typeof each.tablesAdded === "number" && each.tablesAdded > 0 ? each.tablesAdded : 0,
          tablesRemoved:
            typeof each.tablesRemoved === "number" && each.tablesRemoved > 0
              ? each.tablesRemoved
              : 0,
          waiting: typeof each.waiting === "number" && each.waiting > 0 ? each.waiting : 0,
          requests,
          ...(waitingRequests !== undefined && { waitingRequests }),
          ...(accepted !== undefined && { accepted }),
          blockIds,
        },
      ];
    });
  } catch (error) {
    log?.warn("agents.ownAiConversation.noteChangesMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return [];
  }
}

export interface StoredResultMeta {
  made?: { mindId: string; title: string }[];
  waiting?: { mindId: string; title: string; count: number }[];
  newest?: string;
  /** Its AI held none of the conversation, and was given only the later messages (#5092). */
  laterOnly?: true;
}

export function parseResultMeta(raw: string | null, log?: Logger): StoredResultMeta {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const meta: StoredResultMeta = {};
    if (Array.isArray(parsed.made)) {
      meta.made = parsed.made.filter(
        (each): each is { mindId: string; title: string } =>
          isRecord(each) && typeof each.mindId === "string" && typeof each.title === "string",
      );
    }
    if (Array.isArray(parsed.waiting)) {
      meta.waiting = parsed.waiting.filter(
        (each): each is { mindId: string; title: string; count: number } =>
          isRecord(each) &&
          typeof each.mindId === "string" &&
          typeof each.title === "string" &&
          typeof each.count === "number",
      );
    }
    if (typeof parsed.newest === "string" && parsed.newest !== "") meta.newest = parsed.newest;
    if (parsed.laterOnly === true) meta.laterOnly = true;
    return meta;
  } catch (error) {
    log?.warn("agents.ownAiConversation.resultMetaMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return {};
  }
}

export interface InsertTurnRowInput {
  id: string;
  conversationId: string;
  mindId: string;
  mindTitle: string;
  request: string;
  selection: string;
  purposeJson: string | null;
  requestPayloadJson: string | null;
  outcome: "waiting" | "working";
  at: string;
}

export function insertTurnRow(
  db: Database,
  input: InsertTurnRowInput,
  touchNote: (conversationId: string, mindId: string, mindTitle: string, at: string) => void,
): void {
  db.transaction(() => {
    db.run(
      `INSERT INTO own_ai_turns
         (id, conversation_id, mind_id, mind_title, request, selection, purpose, request_payload, outcome, created_at, updated_at, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.id,
        input.conversationId,
        input.mindId,
        input.mindTitle,
        input.request,
        input.selection,
        input.purposeJson,
        input.requestPayloadJson,
        input.outcome,
        input.at,
        input.at,
        input.outcome === "working" ? input.at : null,
      ],
    );
    touchNote(input.conversationId, input.mindId, input.mindTitle, input.at);
  });
}

/** Records the model first reported for a turn without overwriting an earlier value (#4303). */
export function recordTurnModel(db: Database, turnId: string, model: string | null): void {
  const clean = model?.trim();
  if (clean) {
    db.run("UPDATE own_ai_turns SET model = ? WHERE id = ? AND model IS NULL", [clean, turnId]);
  }
}

/** Shared SET assignments that erase every User- and Note-bearing turn column on soft delete (#822). */
export const ERASE_TURN_CONTENT_SQL =
  "request = '', selection = '', request_payload = NULL, purpose = NULL, reply = '', reply_citations = '[]', check_doc = NULL, problem = NULL, problem_detail = NULL, result_meta = NULL, mind_title = '', note_changes = '[]', steps = '[]', worked_ms = NULL, reading = NULL, read_versions = '[]', compacted = 0";

/**
 * Deletes a request that was never sent, its words cleared, as a deletion to sync (#3765): one
 * still waiting too when `waiting`. Whether there was one; the User's problem when it can't be
 * written.
 */
export function discardTurn(
  db: Database,
  log: Logger,
  input: { conversationId: string; turnId: string; at: string; waiting: boolean },
): boolean {
  const { conversationId, turnId, at, waiting } = input;
  try {
    return (
      db.all<{ id: string }>(
        `UPDATE own_ai_turns SET ${ERASE_TURN_CONTENT_SQL}, deleted_at = ?, updated_at = ? WHERE id = ? AND conversation_id = ? AND outcome IN ('unsent', ?) AND deleted_at IS NULL RETURNING id`,
        [at, at, turnId, conversationId, waiting ? "waiting" : "unsent"],
      ).length > 0
    );
  } catch (error) {
    log.warn("agents.ownAiConversation.notDiscarded", {
      turnId,
      error: error instanceof Error ? error.name : "unknown",
    });
    throw new TranslatableError({ key: "error.noteAsk.notDiscarded" });
  }
}

/** A completed turn's outcome, steps, reading and reported model, as `own_ai_turns` keeps them. */
export function finishedTurnColumns(input: FinishedTurnInput) {
  const { runRecord, outcome } = input;
  const kept = runRecord ? persistedStepsOf(runRecord.steps, outcome === "stopped") : [];
  return {
    outcome,
    problem: input.problem,
    problem_detail: input.problemDetailJson,
    result_meta: input.resultMetaJson,
    seen_at: input.seenAt,
    reply: input.reply,
    reply_citations: JSON.stringify(input.replyCitations),
    mode: input.mode,
    model: input.turnModel?.trim() || null,
    changed_count: input.changedCount,
    note_changes: JSON.stringify(input.noteChanges),
    ended_at_ask: input.endedAtAsk ? 1 : 0,
    steps: JSON.stringify(kept),
    worked_ms: runRecord ? Math.max(0, Math.round(runRecord.workedMs)) : null,
    reading: runRecord && runRecord.reading !== null ? JSON.stringify(runRecord.reading) : null,
    read_versions: runRecord ? JSON.stringify(runRecord.readVersions) : "[]",
    compacted: runRecord?.compacted ? 1 : 0,
    updated_at: input.now,
  };
}

export type FinishedTurnColumns = ReturnType<typeof finishedTurnColumns>;

export function persistFinishedTurn(
  db: Database,
  turnId: string,
  columns: FinishedTurnColumns,
): void {
  db.run(
    `UPDATE own_ai_turns
     SET outcome = ?, problem = ?, problem_detail = ?, result_meta = ?,
         seen_at = COALESCE(seen_at, ?), reply = ?, reply_citations = ?, mode = ?,
         model = COALESCE(model, ?), changed_count = ?, note_changes = ?, ended_at_ask = ?,
         steps = ?, worked_ms = ?, reading = ?, read_versions = ?, compacted = ?, updated_at = ?
     WHERE id = ?`,
    [
      columns.outcome,
      columns.problem,
      columns.problem_detail,
      columns.result_meta,
      columns.seen_at,
      columns.reply,
      columns.reply_citations,
      columns.mode,
      columns.model,
      columns.changed_count,
      columns.note_changes,
      columns.ended_at_ask,
      columns.steps,
      columns.worked_ms,
      columns.reading,
      columns.read_versions,
      columns.compacted,
      columns.updated_at,
      turnId,
    ],
  );
}
