import type {
  CitationAttributes,
  ClaimCalculation,
  ClaimVerdict,
  UnsupportedReason,
} from "../../api";

/** One Document's wording that can replace the contradicted part of a sentence. */
export interface ClaimCorrectionChoice {
  wording: string;
  evidence: CitationAttributes;
}

/** A confirmed contradiction's exact old substring and the Document wording choices for it. */
export interface ClaimCorrection {
  from: string;
  choices: ClaimCorrectionChoice[];
}

/** Words of a checked sentence and what to write in their place. */
export interface ClaimChange {
  replace: string;
  with: string;
}

/**
 * The verdict a Check gave on a quote its scan was unsure of a word of (#4346), kept on the Not
 * checked mark it stays until the User says the quote matches the page (`pageChecked` on each of
 * those quotes). `found`: the quotes it gave that the Citation check found, beside them.
 */
export interface GivenVerdict {
  verdict: ClaimVerdict;
  says: string | null;
  unsupported: UnsupportedReason | null;
  calculation: ClaimCalculation | null;
  /** The words the Check gave in place of the sentence's, for a verdict that needs a look. */
  change?: ClaimChange;
  /** A contradiction's wording from the Document, offered in place of the sentence's. */
  correction?: ClaimCorrection;
  found: CitationAttributes[];
}
