import type { Database } from "./storage";

/**
 * Every column that names a Note by its id, outside the Note's own row, and whether a row there
 * says the Note was used: a Note made by New note with one is never discarded when its tab closes
 * (#1337). A row counts whether or not it is deleted. A new column with a Note id goes in one of
 * the two lists; a test fails until it does. `ai_outputs.target_id` names a Note or another
 * target, and counts.
 */
export const NOTE_USED_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ["mind_checkpoints", "mind_id"],
  ["ai_use", "mind_id"],
  ["meetings", "mind_id"],
  ["meeting_joins", "mind_id"],
  ["meetings_left_apart", "mind_id"],
  ["calendar_event_notes", "mind_id"],
  ["own_ai_conversations", "mind_id"],
  ["own_ai_turns", "mind_id"],
  ["own_ai_conversation_notes", "mind_id"],
  ["conversation_messages", "asked_from_mind_id"],
  ["conversation_messages", "read_mind_id"],
  ["runs", "mind_id"],
  ["schedules", "mind_id"],
  ["agent_requests", "mind_id"],
  ["agent_file_versions", "mind_id"],
  ["word_packages", "mind_id"],
  ["documents", "your_note_mind_id"],
  ["documents", "meeting_mind_id"],
  ["minds", "duplicated_from_mind_id"],
  ["ai_outputs", "target_id"],
];

/** The columns with a Note id whose rows every Note has, worked out from its own content. */
export const NOTE_CONTENT_COLUMNS: Readonly<Record<string, string>> = {
  "mind_updates.mind_id": "its Yjs document itself, judged by what it holds",
  "mind_blocks.mind_id": "its Blocks as text, read from its content",
  "mind_block_reads.mind_id": "when its Blocks were last read into mind_blocks",
  "mind_reframed_results.mind_id": "its results worked out again from its content",
};

const usedSqlFor = (columns: readonly (readonly [string, string])[]) =>
  `SELECT 1 AS one WHERE ${columns
    .map(([table, column]) => `EXISTS (SELECT 1 FROM ${table} WHERE ${column} = ?)`)
    .join(" OR ")}`;

const USED_SQL = usedSqlFor(NOTE_USED_COLUMNS);
const USED_WITHOUT_WORD_PACKAGE = NOTE_USED_COLUMNS.filter(([table]) => table !== "word_packages");
const USED_WITHOUT_WORD_PACKAGE_SQL = usedSqlFor(USED_WITHOUT_WORD_PACKAGE);

/** Whether the store holds a row that says the Note was used: see `NOTE_USED_COLUMNS`. */
export function noteUsedInStore(
  db: Database,
  mindId: string,
  options?: { ignoreInitialWordPackage?: boolean },
): boolean {
  if (options?.ignoreInitialWordPackage) {
    const otherUsed =
      db.get(
        USED_WITHOUT_WORD_PACKAGE_SQL,
        USED_WITHOUT_WORD_PACKAGE.map(() => mindId),
      ) !== undefined;
    if (otherUsed) return true;
    const packages =
      db.get<{ count: number }>("SELECT COUNT(*) AS count FROM word_packages WHERE mind_id = ?", [
        mindId,
      ])?.count ?? 0;
    return packages > 1;
  }
  return (
    db.get(
      USED_SQL,
      NOTE_USED_COLUMNS.map(() => mindId),
    ) !== undefined
  );
}
