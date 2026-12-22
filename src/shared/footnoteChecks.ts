/**
 * Which checks count on a footnote's words (#4978): a sentence's check used to be written on the
 * words of the footnotes in it too, where it says nothing of what they say.
 */
import type { ClaimCheckAttributes } from "../core/api";
import { readJudgedWith } from "./claimChecks";
import { isRecord } from "./record";

/** `check` as a footnote's words keep it. */
export const checkForFootnote = (check: ClaimCheckAttributes): ClaimCheckAttributes => ({
  ...check,
  judgedWith: { ...check.judgedWith, footnote: "1" },
});

/** Whether a check, as read or as its mark holds it, was made for the footnote whose words hold it. */
export const madeForFootnote = (check: unknown): boolean =>
  isRecord(check) && readJudgedWith(check.judgedWith)?.footnote !== undefined;
