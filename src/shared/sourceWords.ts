import { findQuoteOccurrences } from "./quoteMatch";

const JOINED = /[\p{L}\p{N}]$/u;
const JOINS = /^[\p{L}\p{N}]/u;
const HAN_END = /\p{Script=Han}$/u;
const HAN_START = /^\p{Script=Han}/u;

/** Whether `before` and `after`, read together, are one word or one number cut in two. */
const cuts = (before: string, after: string): boolean =>
  (JOINED.test(before) && JOINS.test(after) && !HAN_END.test(before) && !HAN_START.test(after)) ||
  (/\d[.,]$/.test(before) && /^\d/.test(after)) ||
  (/\d$/.test(before) && /^[.,]\d/.test(after)) ||
  (/(?:^|[^\p{L}\p{N}])[-−]$/u.test(before) && /^\p{Sc}?\d/u.test(after));

/** Whether `words` stand whole in `quote`: the source's own, not half of a longer word or number. */
export const standsIn = (quote: string, words: string): boolean =>
  words.trim() !== "" &&
  findQuoteOccurrences(quote, words).some(
    ({ start, end }) =>
      !cuts(quote.slice(0, start), quote.slice(start)) &&
      !cuts(quote.slice(0, end), quote.slice(end)),
  );
