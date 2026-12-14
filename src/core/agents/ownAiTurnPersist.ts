import type { Logger } from "../adapters";
import type {
  NoteCitation,
  NoteStep,
  NoteTurn,
  NoteTurnChange,
  NoteTurnProblem,
  NoteTurnReading,
} from "../api";
import { TranslatableError } from "../errors";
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

export interface PersistFinishedTurnInput {
  turnId: string;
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

/** Records the model first reported for a turn without overwriting an earlier value (#4303). */
export function recordTurnModel(db: Database, turnId: string, model: string | null): void {
  const clean = model?.trim();
  if (clean) {
    db.run("UPDATE own_ai_turns SET model = ? WHERE id = ? AND model IS NULL", [clean, turnId]);
  }
}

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
        `UPDATE own_ai_turns SET request = '', selection = '', reply = '', reply_citations = '[]', check_doc = NULL, problem_detail = NULL, result_meta = NULL, mind_title = '', steps = '[]', worked_ms = NULL, reading = NULL, read_versions = '[]', compacted = 0, deleted_at = ?, updated_at = ? WHERE id = ? AND conversation_id = ? AND outcome IN ('unsent', ?) AND deleted_at IS NULL RETURNING id`,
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

/** Persists a completed turn's outcome, steps, reading and reported model on `own_ai_turns`. */
export function persistFinishedTurn(db: Database, input: PersistFinishedTurnInput): void {
  const { runRecord, outcome } = input;
  const kept = runRecord ? persistedStepsOf(runRecord.steps, outcome === "stopped") : [];
  const workedMs = runRecord ? Math.max(0, Math.round(runRecord.workedMs)) : null;
  const readingJson =
    runRecord && runRecord.reading !== null ? JSON.stringify(runRecord.reading) : null;
  const versionsJson = runRecord ? JSON.stringify(runRecord.readVersions) : "[]";
  const compacted = runRecord?.compacted ? 1 : 0;
  const cleanModel = input.turnModel?.trim() || null;
  db.run(
    `UPDATE own_ai_turns
     SET outcome = ?, problem = ?, problem_detail = ?, result_meta = ?,
         seen_at = COALESCE(seen_at, ?), reply = ?, reply_citations = ?, mode = ?,
         model = COALESCE(model, ?), changed_count = ?, note_changes = ?, ended_at_ask = ?,
         steps = ?, worked_ms = ?, reading = ?, read_versions = ?, compacted = ?, updated_at = ?
     WHERE id = ?`,
    [
      outcome,
      input.problem,
      input.problemDetailJson,
      input.resultMetaJson,
      input.seenAt,
      input.reply,
      JSON.stringify(input.replyCitations),
      input.mode,
      cleanModel,
      input.changedCount,
      JSON.stringify(input.noteChanges),
      input.endedAtAsk ? 1 : 0,
      JSON.stringify(kept),
      workedMs,
      readingJson,
      versionsJson,
      compacted,
      input.now,
      input.turnId,
    ],
  );
}
