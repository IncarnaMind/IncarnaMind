import type { Database } from "../storage";
import { isMeetingNotesPurpose, parseStoredNoteRequestPurpose } from "./noteAskPurpose";
import { ERASE_TURN_CONTENT_SQL } from "./ownAiTurnPersist";

const pressOf = (purpose: string | null) =>
  isMeetingNotesPurpose(parseStoredNoteRequestPurpose(purpose));

/**
 * One line for one press of Write notes that never reached the User's own AI (#4319). A press
 * handed over by its link leaves no line; a refused one takes the place of the Note's earlier
 * press that was never sent, keeping its own reason. A request the User typed is never taken, nor
 * a press whose words they edited while it waited: it keeps the press's purpose.
 */
export function settleUnsentWriteNotes(
  db: Database,
  input: { turnId: string; refused: boolean; at: string },
): void {
  const { turnId, refused, at } = input;
  const turn = db.get<{ mind_id: string; purpose: string | null; request: string }>(
    "SELECT mind_id, purpose, request FROM own_ai_turns WHERE id = ? AND deleted_at IS NULL",
    [turnId],
  );
  if (!turn || !pressOf(turn.purpose)) return;
  const gone = refused
    ? db
        .all<{ id: string; purpose: string | null }>(
          "SELECT id, purpose FROM own_ai_turns WHERE mind_id = ? AND id <> ? AND request = ? AND outcome = 'unsent' AND deleted_at IS NULL",
          [turn.mind_id, turnId, turn.request],
        )
        .filter((each) => pressOf(each.purpose))
        .map((each) => each.id)
    : [turnId];
  for (const id of gone) {
    db.run(
      `UPDATE own_ai_turns SET ${ERASE_TURN_CONTENT_SQL}, deleted_at = ?, updated_at = ? WHERE id = ?`,
      [at, at, id],
    );
  }
}
