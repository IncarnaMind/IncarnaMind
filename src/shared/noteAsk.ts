/** Maximum trimmed character length of what the User types in a Note's input or selects to ask about (#3919, #822). */
export const MAX_NOTE_ASK_CHARS = 20_000;

/** A turn step shape as `turnReportedCheck` and `replyCheckable` read it. */
export interface CheckableTurnStep {
  kind: string;
  tool?: string;
  done?: boolean;
  stopped?: boolean;
}

/** Whether a turn's steps include at least one accepted `report_check` call (#4872). */
export const turnReportedCheck = (steps: readonly CheckableTurnStep[] | undefined): boolean =>
  steps?.some(
    (step) =>
      step.kind === "call" &&
      step.tool === "report_check" &&
      step.done === true &&
      step.stopped !== true,
  ) === true;

/**
 * Whether a reply of the User's own AI in a Note's conversation can be checked: it landed, or landed
 * with the work it put in the background stopped, has words, and did not report a check of the Note
 * via `report_check`. The column offers Check and "Put it in the note" exactly where the core takes
 * it (#4392, #4872).
 */
export const replyCheckable = (turn: {
  outcome: string;
  problem?: string | null;
  reply: string;
  steps?: readonly CheckableTurnStep[];
}): boolean =>
  (turn.outcome === "landed" ||
    (turn.outcome === "failed" && turn.problem === "background-stopped")) &&
  turn.reply.trim() !== "" &&
  !turnReportedCheck(turn.steps);
