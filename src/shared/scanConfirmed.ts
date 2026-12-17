import type {
  CitationAttributes,
  ClaimCheckAttributes,
  ClaimCheckBasis,
  ClaimCheckResult,
  GivenVerdict,
} from "../core/api";
import { pageConfirmed } from "./citations";
import { readClaimChange } from "./claimChange";
import {
  partWithResult,
  planOf,
  readClaimCalculation,
  readClaimCorrection,
  readUnsupportedReason,
} from "./claimParts";
import { isRecord } from "./record";
import { verdictBackedBy } from "./scanBacked";

type ScanFields = Pick<ClaimCheckBasis, "given" | "scanQuotes">;

const citationList = (value: unknown): CitationAttributes[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is CitationAttributes => isRecord(item) && typeof item.documentId === "string",
      )
    : [];

/** The verdict a Check gave on a quote its scan was unsure of (#4346); null when it isn't one. */
function readGivenVerdict(value: unknown): GivenVerdict | null {
  if (!isRecord(value)) return null;
  const verdict = (["supported", "unsupported", "contradicted"] as const).find(
    (each) => each === value.verdict,
  );
  if (!verdict) return null;
  const change = readClaimChange(value.change);
  const correction = verdict === "contradicted" ? readClaimCorrection(value.correction) : null;
  return {
    verdict,
    says: typeof value.says === "string" ? value.says : null,
    unsupported: readUnsupportedReason(value.unsupported),
    calculation: readClaimCalculation(value.calculation),
    ...(change && { change }),
    ...(correction && { correction }),
    found: citationList(value.found),
  };
}

/** What a mark stores of its scan's unsure quotes (#4346), read safely. */
export function readScanFields(value: Record<string, unknown>): ScanFields {
  const given = readGivenVerdict(value.given);
  const scanQuotes = citationList(value.scanQuotes);
  return { ...(given && { given }), ...(scanQuotes.length > 0 && { scanQuotes }) };
}

/**
 * Of `fields`, those a check as it reads now keeps: the verdict held back only while it is Not
 * checked for the word, the quotes beside it once it has a result. A mark's parts carry neither.
 */
export function keepScanFields(
  check: { state: unknown; reason?: unknown },
  { given, scanQuotes }: ScanFields,
): ScanFields {
  return {
    ...(given && check.state === "not-checked" && check.reason === "unsure-word" && { given }),
    ...(scanQuotes && check.state !== "checking" && { scanQuotes }),
  };
}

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

/**
 * The quotes a mark keeps beside its verdict for a scan's unsure words (#4346): those
 * quotes, the found quotes of the verdict it kept and its figure's inputs. What a wall weighs with
 * its other quotes, since the card shows them.
 */
export const keptQuotes = (kept: ScanFields): CitationAttributes[] => [
  ...(kept.scanQuotes ?? []),
  ...(kept.given?.found ?? []),
  ...(kept.given?.calculation?.figure.inputs.map((input) => input.citation) ?? []),
];
