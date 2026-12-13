import type {
  NoteCitation,
  NoteStep,
  NoteTurn,
  NoteTurnChange,
  NoteTurnProblem,
  NoteTurnReading,
} from "../api";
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
