import type { CitationCheckReason } from "../core/api";

/**
 * Why a quote stored with a Calculated figure or a claim wasn't found or can't be checked: a
 * stored reason outside these makes the Citation unreadable.
 */
export const QUOTE_REASONS = [
  "quote-not-on-pages",
  "quoted-words-not-on-pages",
  "pages-outside-passage",
  "too-many-pages",
  "in-several-places",
  "no-text",
  "hidden-sheet",
  "hidden-text",
  "document-removed",
] as const satisfies readonly CitationCheckReason[];
