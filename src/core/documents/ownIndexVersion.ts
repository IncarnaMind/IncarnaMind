/**
 * The oldest version whose keyword upgrade also populated `passages_own_fts` with each Passage's
 * non-overlapping text (#3989). Documents below this version keep working through `passages_fts`
 * until `upgradeKeywordIndex` fills `passages_own_fts` in the background; no file is re-read.
 *
 * Kept in a leaf module so search SQL helpers never pull in `processing.ts` / `extract.ts`.
 */
export const OWN_INDEX_CURRENT_SINCE = 35;

/**
 * The oldest version whose keyword index (`passages_fts`, `passages_own_fts`) also indexes
 * worked-out formula values for workbooks whose formulas saved no cached result.
 */
export const WORKED_INDEX_CURRENT_SINCE = 47;

/** Oldest `keywords_version` that is current for a Document of `kind`. */
export const keywordsCurrentSince = (kind: string): number =>
  kind === "xlsx" ? WORKED_INDEX_CURRENT_SINCE : OWN_INDEX_CURRENT_SINCE;
