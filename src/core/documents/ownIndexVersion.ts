/**
 * Keyword index versions kept apart from `PROCESSING_VERSION` so search index improvements upgrade
 * existing Libraries in the background from stored Passages and Units without reading files again.
 *
 * - `OWN_INDEX_CURRENT_SINCE` (35): oldest version whose keyword upgrade populated
 *   `passages_own_fts` (#3989). Documents below this keep working via `passages_fts` fallback.
 * - `KEYWORDS_INDEX_VERSION` (47): current version of `passages_fts` / `passages_own_fts`
 *   (47: comma-free number tokens so "1200000" never hits "1,200,000,000", and User-given
 *   Transcript speaker names indexed per Passage, #5248).
 *
 * Kept in a leaf module so search SQL helpers never pull in `processing.ts` / `extract.ts`.
 */
export const OWN_INDEX_CURRENT_SINCE = 35;
export const KEYWORDS_INDEX_VERSION = 47;
