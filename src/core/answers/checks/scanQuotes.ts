/**
 * A verdict given on quotes a scan was unsure of a word of (#4346), for the User's own AI's Check
 * and the built-in one alike.
 */
import { verdictBackedBy } from "../../../shared/scanBacked";
import { keepScanFields } from "../../../shared/scanConfirmed";
import { unsureStretches, unsureWordsDetail } from "../../../shared/unsureWords";
import type {
  CheckedVersion,
  Citation,
  ClaimChange,
  ClaimCheckAttributes,
  ClaimCheckBasis,
  ClaimCheckResult,
  GivenVerdict,
} from "../../api";
import { uniqueCitations } from "./checkResults";
import { cantCheckOf, fallbackOf, notCheckedFallback } from "./evidenceFallback";
import type { JudgedVerdict } from "./judgedOutside";

export interface ScanQuotesInput {
  /** The sentence as checked. */
  readonly sentence: string;
  /** The verdict as it reads on every quote it gave, found or not: what the User may confirm. */
  readonly asGiven: ClaimCheckResult;
  readonly change?: ClaimChange | null;
  /** The quotes the Citation check found. */
  readonly found: readonly Citation[];
  /** The quotes in scope the scan was unsure of a word of. */
  readonly unsure: readonly Citation[];
  /** The verdict's line of working, where it worked a figure out from `found`. */
  readonly workedOut?: string;
}

/**
 * `result` with the quotes its scan was unsure of (#4346). Where the found quotes alone back the
 * verdict (`verdictBackedBy`), it stands, and those quotes are shown beside it. Otherwise it is Not
 * checked for the unsure word until the User says the quote matches the page, and keeps the
 * verdict given and its found quotes for then. Not found, a view and a verdict a run or a limit
 * stopped are left as they are: a scan's quote takes Supported away here, never gives it.
 */
export function withScanQuotes(result: ClaimCheckResult, input: ScanQuotesInput): ClaimCheckResult {
  const [first, ...more] = input.unsure;
  const { asGiven } = input;
  if (
    !first ||
    asGiven.verdict === "not-checked" ||
    (asGiven.verdict === "unsupported" &&
      asGiven.unsupported?.word !== "overstated" &&
      asGiven.unsupported?.word !== "partly-supported") ||
    (result.verdict === "not-checked" && result.reason !== "unsure-word")
  ) {
    return result;
  }
  const given: GivenVerdict = {
    verdict: asGiven.verdict,
    says: asGiven.says,
    unsupported: asGiven.unsupported,
    calculation: asGiven.calculation,
    ...(input.change && { change: input.change }),
    ...(asGiven.verdict === "contradicted" &&
      asGiven.correction && { correction: asGiven.correction }),
    found: [...input.found],
  };
  const quotes = input.found.map((citation) => citation.quote);
  if (
    result.verdict !== "not-checked" &&
    verdictBackedBy(
      input.sentence,
      { ...given, ...(input.workedOut && { workedOut: input.workedOut }) },
      quotes,
    )
  ) {
    return { ...result, scanQuotes: [...input.unsure] };
  }
  const versions = new Map<string, CheckedVersion>();
  for (const { documentId, contentHash } of [...result.versions, ...input.found, ...input.unsure])
    versions.set(documentId, { documentId, contentHash });
  return {
    verdict: "not-checked",
    reason: "unsure-word",
    detail: unsureWordsDetail(unsureStretches(first.quote, first.unsure ?? [])),
    evidence: first,
    given,
    ...(more.length > 0 && { scanQuotes: more }),
    versions: [...versions.values()],
    excluded: [...result.excluded],
  };
}

/**
 * `whole`, the sentence's result read from its parts, with what `result` kept of its scan's unsure
 * quotes: a part carries neither the verdict held back nor the quotes beside it.
 */
export function keepScanQuotes(
  whole: ClaimCheckResult,
  result: ClaimCheckResult,
): ClaimCheckResult {
  const beside = result.scanQuotes?.length ? { scanQuotes: result.scanQuotes } : {};
  if (whole.verdict !== "not-checked") return { ...whole, ...beside };
  const given =
    result.verdict === "not-checked" && whole.reason === "unsure-word" ? result.given : undefined;
  return { ...whole, ...beside, ...(given && { given }) };
}

/** `mark` with what `result` keeps of its scan's unsure quotes: a mark's parts carry neither. */
export function markWithScanQuotes(
  mark: ClaimCheckAttributes,
  result: ClaimCheckResult,
): ClaimCheckAttributes {
  const { given: _given, scanQuotes: _beside, ...rest } = mark;
  return { ...rest, ...keepScanFields(rest, scanFieldsOf(result)) };
}

/** What `result` keeps of its scan's unsure quotes (#4346), for its mark. */
const scanFieldsOf = (result: ClaimCheckResult): Pick<ClaimCheckBasis, "given" | "scanQuotes"> => ({
  ...(result.verdict === "not-checked" && result.given && { given: result.given }),
  ...(result.scanQuotes?.length && { scanQuotes: result.scanQuotes }),
});

/**
 * The built-in Check's result with the quotes it gave that the Citation check couldn't check: a
 * verdict with none found takes their reason, and one on a scan's unsure quote is held back as the
 * User's own AI's is (`withScanQuotes`). `judgedOn` reads the verdict on the quotes it is given.
 */
export function withUncheckedQuotes(
  judgedOn: (quotes: readonly Citation[]) => ClaimCheckResult,
  input: {
    sentence: string;
    /** The verdict in the words of `report_check`; none for an Unsupported that named no reason. */
    verdict: JudgedVerdict | undefined;
    found: readonly Citation[];
    /** Every quote it gave, as the Citation check left it. */
    given: readonly Citation[];
  },
): ClaimCheckResult {
  const onFound = judgedOn(input.found);
  const unchecked = cantCheckOf(uniqueCitations(input.given));
  const unsure = unchecked?.unsureQuotes ?? [];
  const fallback =
    onFound.verdict === "not-checked" && onFound.reason === "no-evidence" && input.verdict
      ? fallbackOf(
          input.verdict,
          unchecked,
          [],
          () => true,
          () => false,
        )
      : undefined;
  return withScanQuotes(fallback ? notCheckedFallback(fallback) : onFound, {
    sentence: input.sentence,
    asGiven: unsure.length > 0 && input.found.length === 0 ? judgedOn(unsure) : onFound,
    found: input.found,
    unsure,
    ...(onFound.verdict !== "not-checked" && onFound.workedOut && { workedOut: onFound.workedOut }),
  });
}
