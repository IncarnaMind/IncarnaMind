import type {
  CitationAttributes,
  ClaimCheckAttributes,
  ClaimCheckBasis,
  ClaimCheckResult,
} from "../core/api";
import { pageConfirmed } from "./citations";
import { partWithResult, planOf } from "./claimParts";
import { verdictBackedBy } from "./scanBacked";

const samePlace = (a: CitationAttributes, b: CitationAttributes): boolean =>
  a.documentId === b.documentId &&
  a.passageId === b.passageId &&
  a.quote === b.quote &&
  a.pageFrom === b.pageFrom &&
  a.pageTo === b.pageTo;

/** The quotes of a mark its scan was unsure of a word of, its first one first (#4346). */
export function unsureQuotesOf(
  check: Pick<ClaimCheckBasis, "evidence" | "scanQuotes">,
): CitationAttributes[] {
  return [...(check.evidence ? [check.evidence] : []), ...(check.scanQuotes ?? [])].filter(
    (citation) => citation.check === "cant-check" && citation.checkReason === "unsure-word",
  );
}

/**
 * `check` with the User's word that `quote` matches its page (#535, #4346), on every copy of it the
 * mark keeps: its evidence, its parts' and the quotes beside them.
 */
export function withPageChecked(
  check: ClaimCheckAttributes,
  quote: CitationAttributes,
): ClaimCheckAttributes {
  const checked = (citation: CitationAttributes): CitationAttributes =>
    samePlace(citation, quote) ? { ...citation, pageChecked: true } : citation;
  return {
    ...check,
    evidence: check.evidence && checked(check.evidence),
    ...(check.scanQuotes && { scanQuotes: check.scanQuotes.map(checked) }),
    ...(check.parts && {
      parts: check.parts.map((part) => ({ ...part, evidence: part.evidence.map(checked) })),
    }),
  };
}

/**
 * `check` as the User's word on its scan's quotes makes it (#4346): a mark Not checked for a word
 * its scan was unsure of reads as the verdict it was given once the User said every such quote
 * matches the page, or once those they did back it with the quotes that were found
 * (`verdictBackedBy`). The mark keeps Not checked; this is a reading, never written. Every reading
 * of a mark takes it through here; any other check is itself.
 */
export function withPageConfirmed<Check extends ClaimCheckBasis>(check: Check): Check {
  const { given, evidence } = check;
  if (check.state !== "not-checked" || check.reason !== "unsure-word" || !given || !evidence)
    return check;
  if ((check.parts?.length ?? 0) > 1) return check;
  const unsure = [evidence, ...(check.scanQuotes ?? [])];
  const confirmed = unsure.filter(pageConfirmed);
  if (confirmed.length === 0) return check;
  const quotes = [...given.found, ...confirmed].map((citation) => citation.quote ?? "");
  if (confirmed.length < unsure.length && !verdictBackedBy(check.text, given, quotes)) return check;
  const shown =
    given.verdict === "unsupported"
      ? null
      : pageConfirmed(evidence)
        ? evidence
        : (given.found[0] ?? confirmed[0] ?? null);
  const correction = given.verdict === "contradicted" ? given.correction : undefined;
  const result: ClaimCheckResult = {
    verdict: given.verdict,
    evidence: null,
    says: given.says,
    unsupported: given.unsupported,
    calculation: given.calculation,
    ...(correction && { correction }),
    citedCaseUnchecked: false,
    citedCaseFound: false,
    versions: check.versions,
    excluded: check.excluded,
  };
  const beside = [...given.found, ...unsure].filter((citation) => citation !== shown);
  const { given: _given, scanQuotes: _scanQuotes, correction: _correction, ...rest } = check;
  const scanQuotes = unsure.filter((citation) => citation !== shown);
  return {
    ...rest,
    state: given.verdict,
    reason: null,
    detail: null,
    evidence: shown,
    says: given.says,
    unsupported: given.unsupported,
    calculation: given.calculation,
    ...(correction && { correction }),
    ...(given.change && { change: given.change }),
    ...(scanQuotes.length > 0 && { scanQuotes }),
    ...(check.parts && {
      parts: check.parts.map((part) => ({
        ...partWithResult(planOf(part), result, shown ? [shown, ...beside] : beside),
        decidingEvidence: shown ? 0 : null,
      })),
    }),
  } as Check;
}
