import type { Database } from "../storage";

export interface RecordedQuestionPlace {
  askedFrom: { mindId: string; deleted: boolean } | null;
  folderAskedIn?: string;
}

/** A live Question's Note, Folder and deleted state, read by id; null when gone or not a Question. */
export function readQuestionPlace(db: Database, questionId: string): RecordedQuestionPlace | null {
  const row = db.get<{
    asked_from_mind_id: string | null;
    folder_asked_in: string | null;
    mind_gone: number;
  }>(
    `SELECT msg.asked_from_mind_id, msg.folder_asked_in,
       mind.id IS NULL OR mind.deleted_at IS NOT NULL AS mind_gone
     FROM conversation_messages msg
     JOIN conversations c ON c.id = msg.conversation_id
     LEFT JOIN minds mind ON mind.id = msg.asked_from_mind_id
     WHERE msg.id = ? AND msg.kind = 'question'
       AND msg.deleted_at IS NULL AND c.deleted_at IS NULL`,
    [questionId],
  );
  if (!row) return null;
  return {
    askedFrom:
      row.asked_from_mind_id === null
        ? null
        : { mindId: row.asked_from_mind_id, deleted: row.mind_gone !== 0 },
    ...(row.folder_asked_in !== null && { folderAskedIn: row.folder_asked_in }),
  };
}
