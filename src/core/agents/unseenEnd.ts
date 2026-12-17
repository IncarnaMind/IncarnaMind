/**
 * A request of the User's own AI that ended and that the User hasn't seen, as SQL on the turn
 * table under `alias`: one that finished or failed, one stopped after it changed something or as
 * the app closed, and one not sent for a reason.
 */
export const unseenEndedWhere = (alias: string): string =>
  `${alias}.deleted_at IS NULL AND ${alias}.seen_at IS NULL AND ${alias}.mind_id != ''
   AND (
     ${alias}.outcome IN ('landed', 'failed')
     OR (${alias}.outcome = 'stopped' AND (${alias}.changed_count > 0 OR ${alias}.problem = 'app-closed'))
     OR (${alias}.outcome = 'unsent' AND ${alias}.problem IS NOT NULL)
   )`;

/** `value` of a conversation's newest unseen ended request, as a column over `own_ai_conversations c`. */
const newestUnseenEnded = (value: string): string => `(SELECT ${value}
   FROM own_ai_turns u
   WHERE u.conversation_id = c.id AND ${unseenEndedWhere("u")}
   ORDER BY u.updated_at DESC, u.rowid DESC LIMIT 1)`;

/**
 * The quiet sign of a conversation's newest unseen ended request (#4603): 'landed', 'failed', or
 * NULL for one the User stopped.
 */
export const CONVERSATION_ENDED_COLUMN = newestUnseenEnded(`CASE
     WHEN u.outcome = 'landed' THEN 'landed'
     WHEN u.outcome = 'stopped' AND u.problem IS NOT 'app-closed' THEN NULL
     ELSE 'failed'
   END`);

/** The Note that request was asked in, whose opening marks it seen (#4603). */
export const CONVERSATION_ENDED_IN_COLUMN = newestUnseenEnded("u.mind_id");
