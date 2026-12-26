import type { Citation } from "../../api";

/** Why a sentence's or part's Check could not produce a verdict. */
export type ClaimCheckFailure =
  | "refused"
  | "malformed"
  | "empty"
  | "no-evidence"
  | "no-quote"
  | "number-unquoted"
  | "number-not-worked-out"
  | "unread"
  | "rate-limit"
  | "cost-cap"
  | "plan-limit"
  | "out-of-credit"
  | "failed"
  /** No reply within the check's time limit; its detail is the limit, in seconds. */
  | "timed-out"
  | "stopped"
  | "answer-failed"
  | "too-many"
  | "consent-revoked"
  | "local-mode"
  | "consent-widened"
  | "absence-read-limit"
  | "absence-unconfirmed"
  | "absence-other-document"
  | "found-elsewhere"
  | "kept-inside"
  | "outside-scope"
  /** The sentence checks against Documents the User's own AI cannot read (#4265). */
  | "beyond-reach"
  /** The User's own AI is signed out on this computer (#4265). */
  | "signed-out"
  | "rows-run-failed"
  | "rows-run-timed-out"
  | "rows-unavailable"
  | "rows-cut"
  | "cut-short"
  | "read-budget"
  | "workbook-changed"
  | "workbook-differs"
  | "workbook-external"
  | "workbook-volatile"
  | "workbook-circular"
  | "workbook-not-read"
  | "workbook-no-saved-value"
  | "workbook-unsupported"
  /** A figure whose cell holds text (#2389), which a Check doesn't compare with a number. */
  | "workbook-text"
  | "figures-not-read"
  | "sentence-figures-not-read"
  | "two-readings"
  | "sign-word"
  | "sign-unclear"
  | "readings-unsettled"
  /** IncarnaMind could not keep the evidence for this sentence (#3961). */
  | "evidence-unkept"
  /** The User's own AI twice cited the text being checked, or a draft of it, for the sentence (#5070). */
  | "cites-itself"
  /** A figure's equal number that the quoted table gives in another row's or column's cell. */
  | "other-cell"
  | "library-unsettled"
  /** An Analysis's figure that IncarnaMind didn't work out again: its code's, from the saved run (#2378). */
  | "analysis"
  /** An Analysis's figure whose run the Note no longer keeps, as when its Analysis was deleted (#2378). */
  | "analysis-gone"
  /**
   * An Analysis's figure the claim judge didn't read as named by its sentence, or whose own clause
   * also names another group, a negation or a comparison; its detail is the figure's label (#2378).
   */
  | "analysis-unnamed"
  | "working-not-sent"
  | "assistant-conclusion"
  /** Longer than one bounded agent check result can hold whole, so never judged from a part (#3941). */
  | "too-long"
  /** Quote covers a word text recognition may have misread (#4346). */
  | "unsure-word"
  /** Cited place has no text, e.g. a scan (#4346). */
  | "no-text"
  /** Cited Document has been deleted (#4346). */
  | "document-removed"
  /**
   * No Passage backs it yet, and the scanned pages of the Document it rests on, named in its
   * detail, are still being read (#3289). Checked when the User checks again.
   */
  | "pages-reading"
  /** As "pages-reading", of more than one Document: its detail is how many. */
  | "pages-reading-many";

/** Lookup reasons on an agent's cites when a quote could not be confirmed (`unsure-word`, `no-text`, `document-removed`, #4346). */
export interface CantCheckCites {
  readonly unsureQuotes?: readonly Citation[];
  readonly noTextQuotes?: readonly Citation[];
  readonly documentRemoved?: boolean;
}

/** `not-checked` failure reasons that count as settled rather than retried in `unconfirmed` (#4346). */
export const SETTLED_NOT_CHECKED: ReadonlySet<ClaimCheckFailure> = new Set([
  "kept-inside",
  "library-unsettled",
  "too-long",
  "rows-cut",
  "unsure-word",
  "no-text",
  "document-removed",
  "outside-scope",
]);
