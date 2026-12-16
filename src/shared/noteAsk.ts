/** Maximum trimmed character length of what the User types in a Note's input or selects to ask about (#3919, #822). */
export const MAX_NOTE_ASK_CHARS = 20_000;

/**
 * Whether a reply of the User's own AI in a Note's conversation can be checked: it landed, or landed
 * with the work it put in the background stopped, and it has words. The column offers Check exactly
 * where the core takes it (#4392).
 */
export const replyCheckable = (turn: {
  outcome: string;
  problem?: string | null;
  reply: string;
}): boolean =>
  (turn.outcome === "landed" ||
    (turn.outcome === "failed" && turn.problem === "background-stopped")) &&
  turn.reply.trim() !== "";
