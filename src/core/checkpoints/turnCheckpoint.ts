import type { Checkpoint, CheckpointReason } from "../api";
import type { Database } from "../storage";

interface CheckpointRow {
  id: string;
  mind_id: string;
  reason: string;
  created_at: string;
  name: string | null;
  detail: string | null;
}

const MAX_TRACKED_TURNS = 256;

export interface TurnCheckpointTracker {
  parse(sent: unknown, reason: string, turnInput: unknown): string | null;
  find(mindId: string, turnId: string): Checkpoint | null;
  insert(
    id: string,
    mindId: string,
    reason: CheckpointReason,
    state: Uint8Array,
    snapshot: Uint8Array,
    at: string,
    file: string | null,
    turnId: string | null,
  ): void;
  reuseUnchanged(
    last: CheckpointRow,
    mindId: string,
    reason: CheckpointReason,
    turnId: string | null,
    at: string,
    changed: (mindId: string) => void,
  ): Checkpoint;
}

/**
 * Tracks the single `"accept"` Checkpoint for a `(mindId, turnId)` pair so early apply, Yjs sync,
 * folded multi-write turns, and `request.end` provenance stamping all converge on one row (#4272).
 */
export function createTurnCheckpointTracker(
  db: Database,
  columns: string,
  toCheckpoint: (row: CheckpointRow) => Checkpoint,
): TurnCheckpointTracker {
  const byTurn = new Map<string, string>();
  const keyOf = (mindId: string, turnId: string) => `${mindId}\0${turnId}`;
  const parse = (sent: unknown, reason: string, turnInput: unknown): string | null =>
    sent === null && reason === "accept" && typeof turnInput === "string" && turnInput !== ""
      ? turnInput
      : null;

  const remember = (mindId: string, turnId: string, checkpointId: string) => {
    const key = keyOf(mindId, turnId);
    byTurn.delete(key);
    byTurn.set(key, checkpointId);
    if (byTurn.size > MAX_TRACKED_TURNS) {
      const oldest = byTurn.keys().next().value;
      if (oldest !== undefined) byTurn.delete(oldest);
    }
  };

  const find = (mindId: string, turnId: string): Checkpoint | null => {
    const key = keyOf(mindId, turnId);
    const cachedId = byTurn.get(key);
    if (cachedId) {
      const cached = db.get<CheckpointRow>(
        `SELECT ${columns} FROM mind_checkpoints
         WHERE id = ? AND mind_id = ? AND deleted_at IS NULL`,
        [cachedId, mindId],
      );
      if (cached) return toCheckpoint(cached);
      byTurn.delete(key);
    }
    const row = db.get<CheckpointRow>(
      `SELECT ${columns} FROM mind_checkpoints
       WHERE mind_id = ? AND turn_id = ? AND reason = 'accept' AND deleted_at IS NULL
       ORDER BY created_at ASC, rowid ASC LIMIT 1`,
      [mindId, turnId],
    );
    if (!row) return null;
    remember(mindId, turnId, row.id);
    return toCheckpoint(row);
  };

  const reuseUnchanged = (
    last: CheckpointRow,
    mindId: string,
    reason: CheckpointReason,
    turnId: string | null,
    at: string,
    changed: (mindId: string) => void,
  ): Checkpoint => {
    const upgraded = last.reason === "idle" && reason !== "idle";
    if (upgraded) {
      db.run("UPDATE mind_checkpoints SET reason = ?, updated_at = ? WHERE id = ?", [
        reason,
        at,
        last.id,
      ]);
      changed(mindId);
    }
    if (turnId) {
      remember(mindId, turnId, last.id);
      db.run(
        `UPDATE mind_checkpoints
         SET turn_id = COALESCE(turn_id, ?), updated_at = ?
         WHERE id = ? AND deleted_at IS NULL AND turn_id IS NULL`,
        [turnId, at, last.id],
      );
    }
    return upgraded ? { ...toCheckpoint(last), reason } : toCheckpoint(last);
  };

  const insert = (
    id: string,
    mindId: string,
    reason: CheckpointReason,
    state: Uint8Array,
    snapshot: Uint8Array,
    at: string,
    file: string | null,
    turnId: string | null,
  ) => {
    db.run(
      `INSERT INTO mind_checkpoints
         (id, mind_id, reason, data, snapshot, created_at, updated_at, detail, turn_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, mindId, reason, state, snapshot, at, at, file, turnId],
    );
    if (turnId) remember(mindId, turnId, id);
  };

  return { parse, find, insert, reuseUnchanged };
}
