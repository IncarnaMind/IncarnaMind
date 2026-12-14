/**
 * Converts a judged sentence returned by the User's own AI into a `ClaimCheckResult` (#3342, #4299).
 */
import { boundedQuote, partWithResult, resultFromParts } from "../../../shared/claimParts";
import { emptyFigureFinding } from "../../../shared/figureChecks";
import { isLibraryCitation } from "../../../shared/libraryFacts";
import type {
  CheckedVersion,
  Citation,
  CitationAttributes,
  ClaimCheckFailure,
  ClaimCheckResult,
} from "../../api";
import type { FigureOccurrence } from "./figureOccurrences";
import type { JudgedSentence, Worked } from "./judgedOutside";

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

/**
 * Confirmed older-Document quotes a newer dated Document replaced on a `supported` mark (#4376):
 * kept only on `supported`, each found in its Document and from a Document other than the
 * supporting `cites` Documents.
 */
export function confirmedReplacedOf(
  result: ClaimCheckResult,
  replaced: readonly Citation[] | undefined,
  supporting: readonly Citation[],
): CitationAttributes[] {
  if (result.verdict !== "supported" || !replaced?.length) return [];
  const supportingDocs = new Set<string>();
  for (const cite of supporting) {
    if (cite.documentId) supportingDocs.add(cite.documentId);
  }
  if (result.evidence?.documentId) supportingDocs.add(result.evidence.documentId);
  for (const part of result.parts ?? []) {
    for (const cite of part.evidence) {
      if (cite.documentId) supportingDocs.add(cite.documentId);
    }
  }
  const seen = new Set<string>();
  const kept: CitationAttributes[] = [];
  for (const citation of replaced) {
    if (!citation.documentId || isLibraryCitation(citation)) continue;
    if (supportingDocs.has(citation.documentId)) continue;
    const quote = boundedQuote(citation.quote);
    const key = JSON.stringify([
      citation.documentId,
      citation.contentHash,
      citation.passageId,
      citation.pageFrom,
      citation.pageTo,
      quote,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({
      passageId: citation.passageId,
      documentId: citation.documentId,
      documentName: citation.documentName,
      contentHash: citation.contentHash,
      pageFrom: citation.pageFrom,
      pageTo: citation.pageTo,
      location: citation.location,
      quote,
      ...(citation.yourNoteAt !== undefined && { yourNoteAt: citation.yourNoteAt }),
      check: citation.check,
      checkReason: citation.checkReason,
    });
  }
  return kept;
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
): ClaimCheckResult {
  const { verdict } = judged;
  if (verdict !== "supported" && verdict !== "contradicted") {
    const result = resultOf(judged, cited, libraryVersions);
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
  if (!first) return unchecked("no-evidence", null);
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
): ClaimCheckResult {
  const result = onChartValues(resultOf(judged, evidence, libraryVersions), values);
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
  { verdict, explanation, evidenceProblem }: JudgedSentence,
  evidence: readonly Citation[],
  libraryVersions: readonly CheckedVersion[],
): ClaimCheckResult {
  const [quoted] = evidence;
  const read = {
    versions: evidence.map(({ documentId, contentHash }) => ({ documentId, contentHash })),
    excluded: [],
  };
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
      return {
        verdict: "not-checked",
        reason: evidenceProblem === "no-cite" ? "no-quote" : "no-evidence",
        detail: null,
        ...read,
      };
    }
    return { verdict, evidence: quoted, says: explanation, unsupported: null, ...judgment };
  }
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
