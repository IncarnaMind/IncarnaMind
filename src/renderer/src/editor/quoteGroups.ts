import type {
  CitationAttributes,
  CitationCheck,
  ClaimCheckAttributes,
  ClaimCheckPart,
} from "../../../core/api";
import { boundedQuote } from "../../../shared/claimParts";

/** What a quote does for its sentence, as the check that found it said. */
export type QuoteRole = "otherwise" | "so";

/** A check card's quotes, grouped by what they do; `role` null where the check didn't say. */
export interface QuoteGroup<T> {
  role: QuoteRole | null;
  quotes: T[];
}

/**
 * A card's quotes in groups (#3715): those that say otherwise first, then those that say so, as
 * the check named them. Where it named none, a contradicted sentence's one quote is what
 * contradicts it, and any other's quotes stay together with no label. Where a figure was worked out
 * and contradicts the sentence, the quotes it was worked out from don't say so.
 */
export function quoteGroups(
  check: Pick<ClaimCheckAttributes, "otherwise">,
  state: string,
  quotes: readonly CitationAttributes[],
  workedOut = false,
): QuoteGroup<CitationAttributes>[] {
  if (quotes.length === 0) return [];
  if (state === "supported") return [{ role: null, quotes: [...quotes] }];
  const named = check.otherwise;
  if (!named) {
    return [
      {
        role: state === "contradicted" && quotes.length === 1 ? "otherwise" : null,
        quotes: [...quotes],
      },
    ];
  }
  const rank = (quote: CitationAttributes) =>
    quote.quote === null ? -1 : named.indexOf(boundedQuote(quote.quote));
  // Those that say otherwise in the order the check named them, the first the one it named first.
  const otherwise = quotes.filter((quote) => rank(quote) >= 0).sort((a, b) => rank(a) - rank(b));
  return [
    { role: "otherwise" as const, quotes: otherwise },
    {
      role: workedOut && state === "contradicted" ? null : ("so" as const),
      quotes: quotes.filter((quote) => rank(quote) < 0),
    },
  ].filter((group) => group.quotes.length > 0);
}

export function quotePlace(citation: CitationAttributes): string {
  const { documentId, contentHash, passageId, location, pageFrom, pageTo, quote } = citation;
  return JSON.stringify([documentId, contentHash, passageId, location, pageFrom, pageTo, quote]);
}

type Evidence = Pick<ClaimCheckAttributes, "otherwise" | "evidence"> & {
  parts?: readonly Pick<
    ClaimCheckPart,
    "verdict" | "evidence" | "decidingEvidence" | "restsOnEveryQuote" | "coverage"
  >[];
};

type Reading = { shown: { state: string }; reads: Evidence };

/** A quote found verbatim may still be the one that contradicts this sentence. */
export function evidenceCheck(
  claim: Reading | undefined,
  citation: CitationAttributes,
  check: CitationCheck,
): CitationCheck {
  if (check !== "found" || claim?.shown.state !== "contradicted" || !citation.quote) return check;
  const { reads } = claim;
  const key = quotePlace(citation);
  const matches = (quote: CitationAttributes) => quotePlace(quote) === key;
  const conflicts = (quotes: readonly CitationAttributes[]) =>
    quoteGroups(reads, claim.shown.state, quotes).some(
      (group) => group.role === "otherwise" && group.quotes.some(matches),
    );
  const otherwise = reads.parts?.length
    ? reads.parts.some((part) => {
        if (part.verdict !== "contradicted") return false;
        if (
          part.coverage?.members.some(
            (member) => member.verdict === "contradicted" && member.evidence.some(matches),
          )
        )
          return true;
        if (part.restsOnEveryQuote || reads.otherwise) return conflicts(part.evidence);
        const deciding = part.decidingEvidence;
        if (deciding === null) return false;
        const quote = part.evidence[deciding ?? 0];
        return quote && matches(quote);
      })
    : reads.evidence && conflicts([reads.evidence]);
  return otherwise ? "contradicted" : check;
}
