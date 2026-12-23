/**
 * Converts a judged sentence returned by the User's own AI into a `ClaimCheckResult` (#3342, #4299).
 */
import { boundedQuote, partWithResult, resultFromParts } from "../../../shared/claimParts";
import { emptyFigureFinding } from "../../../shared/figureChecks";
import type { CheckedVersion, Citation, ClaimCheckFailure, ClaimCheckResult } from "../../api";
import type { EvidenceScope } from "../../documents/evidence";
import {
  type EvidenceFallback,
  evidenceFallbackFor,
  inScopeCiteOf,
  notCheckedFallback,
  withoutSharedText,
} from "./evidenceFallback";
import type { FigureOccurrence } from "./figureOccurrences";
import type { JudgedSentence, Worked } from "./judgedOutside";
import { separateReplacedFromEvidence } from "./outsideReplaced";
import { withScanQuotes } from "./scanQuotes";
import { versionsRead } from "./searchedTranscripts";

export type { EvidenceFallback };
export { evidenceFallbackFor };

/**
 * Confirms an outside verdict against its in-scope `otherwise` quotes (#4299): a sentence returned
 * as `supported` that carries a confirmed quote under `otherwise` always needs a look, with no
 * suggested `change` kept.
 */
export function confirmOutsideVerdict(
  item: JudgedSentence,
  otherwise: readonly Citation[] | undefined,
  evidence: readonly Citation[],
): { item: JudgedSentence; confirmedOtherwise: Citation[] } {
  const confirmedOtherwise = (otherwise ?? []).filter((citation) => evidence.includes(citation));
  if (item.verdict === "supported" && confirmedOtherwise.length > 0) {
    return {
      item: { ...item, verdict: "contradicted", change: null },
      confirmedOtherwise,
    };
  }
  return { item, confirmedOtherwise };
}

export function otherwiseQuotesOf(
  result: ClaimCheckResult,
  confirmedOtherwise: readonly Citation[],
): string[] {
  return result.verdict === "not-checked"
    ? []
    : [...new Set(confirmedOtherwise.map((citation) => boundedQuote(citation.quote)))];
}

export interface OutsideSentenceResultInput {
  readonly item: JudgedSentence;
  readonly otherwise: readonly Citation[] | undefined;
  readonly replaced: readonly Citation[] | undefined;
  readonly worked: Worked | undefined;
  readonly scopeDocumentIds: ReadonlySet<string>;
  readonly scopeAllDocumentIds: readonly string[] | null;
  readonly excluded: EvidenceScope["excluded"];
  readonly citesItself: ReadonlySet<string | undefined>;
  readonly citedOutside: (documentId: string) => boolean;
  readonly length: number;
  /** The sentence as checked. */
  readonly sentence: string;
  readonly values: readonly FigureOccurrence[] | null;
  readonly libraryVersions: readonly CheckedVersion[];
}

/** Confirms an outside sentence's evidence, fallback reason, and final `ClaimCheckResult`. */
export function resolveOutsideSentenceResult(input: OutsideSentenceResultInput): {
  confirmedItem: JudgedSentence;
  confirmedOtherwise: Citation[];
  evidence: Citation[];
  candidateReplaced: readonly Citation[] | undefined;
  replacedOutsideScope: boolean;
  result: ClaimCheckResult;
} {
  const { scopeDocumentIds, citesItself, citedOutside } = input;
  const inScopeCite = inScopeCiteOf(
    scopeDocumentIds,
    input.scopeAllDocumentIds,
    citesItself,
    citedOutside,
  );
  const { item, leftOut } = withoutSharedText(input.item, inScopeCite, input.excluded);
  // A file cited by path is evidence for the sentence that cites it alone (#3509).
  const inCheckScope = (citation: Citation) =>
    scopeDocumentIds.has(citation.documentId) ||
    (citesItself.has(citation.documentId) && citedOutside(citation.documentId));
  const rawEvidence = item.evidence.filter(inCheckScope);
  const rawReplaced = input.replaced;
  const scopedReplaced = rawReplaced?.filter(inCheckScope);
  const { item: confirmedItem, confirmedOtherwise } = confirmOutsideVerdict(
    item,
    input.otherwise,
    rawEvidence,
  );
  const { evidence, replaced: candidateReplaced } = separateReplacedFromEvidence(
    confirmedItem.verdict,
    rawEvidence,
    scopedReplaced,
  );
  const fallback = evidenceFallbackFor(
    confirmedItem,
    evidence,
    scopeDocumentIds,
    input.scopeAllDocumentIds,
    citesItself,
    citedOutside,
  );
  const judged = input.worked
    ? workedResult(
        confirmedItem,
        input.worked,
        evidence,
        input.length,
        input.values,
        input.libraryVersions,
        fallback,
      )
    : reportedResult(
        confirmedItem,
        evidence,
        input.length,
        input.values,
        input.libraryVersions,
        fallback,
      );
  const unsure = (confirmedItem.cantCheckCites?.unsureQuotes ?? []).filter(inScopeCite);
  const backing = input.worked?.ok ? input.worked.backing : null;
  const found = backing ? backing.evidence : evidence;
  const scanned = withScanQuotes(judged, {
    sentence: input.sentence,
    asGiven: resultOf(confirmedItem, [...found, ...unsure], input.libraryVersions),
    change: confirmedItem.change ?? null,
    found,
    unsure,
    ...(backing?.workedOut && { workedOut: backing.workedOut }),
  });
  const result = leftOut.length === 0 ? scanned : { ...scanned, excluded: leftOut };
  const replacedOutsideScope =
    result.verdict === "supported" &&
    rawReplaced !== undefined &&
    scopedReplaced !== undefined &&
    scopedReplaced.length < rawReplaced.length;
  return {
    confirmedItem,
    confirmedOtherwise,
    evidence,
    candidateReplaced,
    replacedOutsideScope,
    result,
  };
}

/**
 * The result of a verdict that names a calculation or a run, shown as the check's own worked-out
 * marks are: Supported or Contradicted on what it read, with its line of working; Not checked
 * where it gave no result. Any other verdict doesn't rest on it, and keeps it only as its working.
 */
export function workedResult(
  judged: JudgedSentence,
  worked: Worked,
  cited: readonly Citation[],
  length: number,
  values: readonly FigureOccurrence[] | null,
  libraryVersions: readonly CheckedVersion[],
  fallback?: EvidenceFallback,
): ClaimCheckResult {
  const { verdict } = judged;
  if (verdict !== "supported" && verdict !== "contradicted") {
    const result = resultOf(judged, cited, libraryVersions, fallback);
    return onChartValues(
      worked.ok && result.verdict !== "not-checked"
        ? {
            ...result,
            versions: [...result.versions, ...worked.backing.versions],
            ...(worked.backing.working && { working: worked.backing.working }),
          }
        : result,
      values,
    );
  }
  const unchecked = (
    reason: ClaimCheckFailure,
    detail: string | null,
    versions: readonly CheckedVersion[] = [],
  ): ClaimCheckResult => ({
    verdict: "not-checked",
    reason,
    detail,
    versions: [...versions],
    excluded: [],
  });
  if (!worked.ok) return unchecked(worked.reason, worked.detail, worked.versions);
  const { evidence, working, workedOut, versions } = worked.backing;
  const extraOtherwise = (judged.otherwise ?? []).filter(
    (citation) => cited.includes(citation) && !evidence.includes(citation),
  );
  const [first, ...more] = [...evidence, ...extraOtherwise];
  if (!first) return fallback ? notCheckedFallback(fallback) : unchecked("no-evidence", null);
  const result: ClaimCheckResult = {
    verdict,
    evidence: first,
    says: judged.explanation,
    unsupported: null,
    calculation: null,
    ...(working && { working }),
    workedOut,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    versions: [
      ...versions,
      ...extraOtherwise.map(({ documentId, contentHash }) => ({ documentId, contentHash })),
    ],
    excluded: [],
  };
  // Each input of a calculation is shown on its card, as the check's own quotes are.
  return more.length === 0
    ? onChartValues(result, values)
    : resultFromParts([
        partWithResult(
          { kind: "fact", span: { start: 0, end: length } },
          onChartValues(result, values),
          more,
        ),
      ]);
}

/**
 * The result a sentence's mark holds: the agent's verdict, on every Citation it gave that
 * IncarnaMind found. The agent names no one of them as the deciding one, so a verdict on several
 * keeps them all on the sentence's one part, in the order given, and its card shows each (#3587).
 * So does an overstated, partly supported or not found one on a single quote, which a card showed
 * no quote for: what decides those is the agent's explanation, not a quote stating the sentence.
 */
export function reportedResult(
  judged: JudgedSentence,
  evidence: readonly Citation[],
  length: number,
  values: readonly FigureOccurrence[] | null,
  libraryVersions: readonly CheckedVersion[],
  fallback?: EvidenceFallback,
): ClaimCheckResult {
  const result = onChartValues(resultOf(judged, evidence, libraryVersions, fallback), values);
  if (result.verdict === "not-checked" || evidence.length === 0) return result;
  const ownView = judged.verdict === "own-view";
  if (evidence.length === 1 && (result.verdict !== "unsupported" || ownView)) return result;
  // An own view keeps its first quote apart, as its card reads one (#3322).
  const listed = ownView ? evidence.slice(1) : evidence;
  return resultFromParts([
    {
      ...partWithResult({ kind: "fact", span: { start: 0, end: length } }, result, listed),
      restsOnEveryQuote: true,
    },
  ]);
}

const onChartValues = (
  result: ClaimCheckResult,
  values: readonly FigureOccurrence[] | null,
): ClaimCheckResult => (values === null ? result : onEachValue(result, values));

function onEachValue(
  result: ClaimCheckResult,
  values: readonly FigureOccurrence[],
): ClaimCheckResult {
  if (result.verdict === "not-checked" || values.length === 0) return result;
  const { figures: _figures, remainder: _remainder, currencyClause: _clause, ...judgment } = result;
  return {
    ...result,
    figures: values.map((value) => ({ ...emptyFigureFinding(value), result: judgment })),
    remainder: null,
  };
}

function resultOf(
  judged: JudgedSentence,
  evidence: readonly Citation[],
  libraryVersions: readonly CheckedVersion[],
  fallback?: EvidenceFallback,
): ClaimCheckResult {
  const { verdict, explanation, evidenceProblem } = judged;
  const [quoted] = evidence;
  const read = { versions: versionsRead(judged, evidence), excluded: [] };
  if (verdict === "library-unsettled") {
    const versions = [
      ...new Map(
        [...read.versions, ...libraryVersions].map((version) => [version.documentId, version]),
      ).values(),
    ];
    return {
      verdict: "not-checked",
      reason: "library-unsettled",
      detail: null,
      versions,
      excluded: [],
    };
  }
  const judgment = {
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    ...read,
  };
  if (verdict === "supported" || verdict === "contradicted") {
    // The one thing IncarnaMind confirms: the verdict's quote is in its Document.
    if (!quoted) {
      if (fallback) return notCheckedFallback(fallback);
      return {
        verdict: "not-checked",
        reason: evidenceProblem === "no-cite" ? "no-quote" : "no-evidence",
        detail: null,
        ...read,
      };
    }
    return { verdict, evidence: quoted, says: explanation, unsupported: null, ...judgment };
  }
  if (!quoted && fallback) return notCheckedFallback(fallback);
  return {
    verdict: "unsupported",
    evidence: null,
    says: null,
    unsupported: {
      word: verdict === "nothing-to-check" ? "not-found" : verdict,
      reason: explanation,
      covered: null,
      uncovered: null,
      ...(quoted && { found: true as const, quoted }),
    },
    ...judgment,
  };
}
