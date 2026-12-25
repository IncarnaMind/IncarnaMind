import { isRecord } from "./errors";
import type { Database } from "./storage";

const PURGED = "(SELECT id FROM minds WHERE purged_at IS NOT NULL)";
const IN = "IN (SELECT value FROM json_each(?))";
const NAMED_IN: readonly (readonly [table: string, column: string, ofConversation: string])[] = [
  ["own_ai_turns", "note_changes", `conversation_id ${IN}`],
  ["own_ai_turns", "result_meta", `conversation_id ${IN}`],
  ["own_ai_turns", "steps", `conversation_id ${IN}`],
  [
    "own_ai_questions",
    "our_tool",
    `turn_id IN (SELECT id FROM own_ai_turns WHERE conversation_id ${IN})`,
  ],
];

/**
 * Clears the names of Notes deleted permanently from what is kept of the conversations with an AI
 * that worked on them, where other Notes keep the conversation. What was said in it stays. The
 * rows' `updated_at` stays too: a conversation shows it as when its AI made a thing.
 */
export function forgetNoteNames(db: Database): void {
  const conversations = db.all<{ id: string }>(
    `SELECT conversation_id AS id FROM own_ai_conversation_notes
       WHERE mind_title <> '' AND mind_id IN ${PURGED}
     UNION SELECT conversation_id FROM own_ai_turns
       WHERE mind_title <> '' AND mind_id IN ${PURGED}
     UNION SELECT conversation_id FROM ai_outputs
       WHERE title <> '' AND kind = 'note' AND conversation_id IS NOT NULL
         AND target_id IN ${PURGED}`,
  );
  if (conversations.length > 0) {
    const purged = new Set(db.all<{ id: string }>(PURGED.slice(1, -1)).map(({ id }) => id));
    const list = JSON.stringify(conversations.map(({ id }) => id));
    for (const [table, column, ofConversation] of NAMED_IN) {
      for (const { id, json } of db.all<{ id: string; json: string }>(
        `SELECT id, ${column} AS json FROM ${table}
         WHERE ${column} LIKE '%"mindId"%' AND ${ofConversation}`,
        [list],
      )) {
        const cleared = withoutNames(json, purged);
        if (cleared !== json)
          db.run(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [cleared, id]);
      }
    }
  }
  for (const table of ["own_ai_conversation_notes", "own_ai_turns"]) {
    db.run(`UPDATE ${table} SET mind_title = '' WHERE mind_title <> '' AND mind_id IN ${PURGED}`);
  }
  db.run(
    `UPDATE ai_outputs SET title = '' WHERE kind = 'note' AND title <> '' AND target_id IN ${PURGED}`,
  );
}

/** `json` with no name on what is about one of `purged`; a file's own title, beside its id, stays. */
function withoutNames(json: string, purged: ReadonlySet<string>): string {
  try {
    return JSON.stringify(JSON.parse(json), (_key, value: unknown) => {
      if (!isRecord(value) || typeof value.mindId !== "string" || !purged.has(value.mindId)) {
        return value;
      }
      if (value.fileId !== undefined || value.handed !== undefined) return value;
      const named = ["title", "summary", "target"].filter((key) => key in value);
      return { ...value, ...Object.fromEntries(named.map((key) => [key, ""])) };
    });
  } catch {
    // What can't be parsed isn't shown either.
    return json;
  }
}
