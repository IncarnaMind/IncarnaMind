import type { AnswerAnalysis, CheckWorking, ClaimCheckFailure } from "../../api";

/** The rows of each sheet or CSV file an Analysis read. */
export const rowsOf = (run: AnswerAnalysis) =>
  run.inputs.flatMap((input) => (input.kind === "range" ? [input] : []));

/** Why a sentence whose working didn't finish isn't checked. */
export const endedAs = ({ end }: AnswerAnalysis): ClaimCheckFailure =>
  end.kind === "timed-out"
    ? "rows-run-timed-out"
    : end.kind === "unavailable"
      ? "rows-unavailable"
      : "rows-run-failed";

/** The most of a working's code, in characters, that a check keeps for its card. */
const CODE_KEPT = 4_000;

/** What a check keeps of the Analysis its verdict rests on. */
export const workingOf = (run: AnswerAnalysis): CheckWorking => ({
  title: run.title,
  code: run.code.slice(0, CODE_KEPT),
  rows: rowsOf(run).map(({ citation, range, rows }) => ({ citation, range, count: rows })),
  ranAt: run.ranAt,
});
