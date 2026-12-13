/**
 * Converts a judged sentence returned by the User's own AI into a `ClaimCheckResult` (#3342, #4299).
 */
import { boundedQuote, partWithResult, resultFromParts } from "../../../shared/claimParts";
import { emptyFigureFinding } from "../../../shared/figureChecks";
import { unsureStretches, unsureWordsDetail } from "../../../shared/unsureWords";
import type { CheckedVersion, Citation, ClaimCheckFailure, ClaimCheckResult } from "../../api";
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

export interface EvidenceFallback {
  readonly reason: ClaimCheckFailure;
  readonly detail: string | null;
  readonly detailDocumentId?: string;
  readonly evidence?: Citation | null;
  readonly versions: readonly CheckedVersion[];
}

/**
 * Fallback Not checked reason when an outside verdict has no confirmed in-scope quote (#4346).
 * `not-found` stays Not found; `overstated` and `partly-supported` fall back only on in-scope
 * `unsure-word` or `no-text`; `supported` and `contradicted` also report `document-removed` and
 * `outside-scope` (for Library Documents, never path-cited files).
 */
export function evidenceFallbackFor(
  item: JudgedSentence,
  inScopeEvidence: readonly Citation[],
  scopeDocumentIds: ReadonlySet<string>,
  scopeAllDocumentIds: readonly string[] | null,
  citesItself: ReadonlySet<string | undefined>,
  citedOutside: (documentId: string) => boolean,
): EvidenceFallback | undefined {
  if (inScopeEvidence.length > 0) return undefined;
  const { verdict, cantCheckCites } = item;
  // A no-text Document has no Passages so `scopeDocumentIds` omits it even when it sits in scope.
  const inNoteScope = (documentId: string) =>
    scopeDocumentIds.has(documentId) ||
    (scopeAllDocumentIds === null
      ? !citedOutside(documentId)
      : scopeAllDocumentIds.includes(documentId));
  const inScopeCite = (citation: Citation) =>
    inNoteScope(citation.documentId) ||
    (citesItself.has(citation.documentId) && citedOutside(citation.documentId));
  const inScopeUnsure = (cantCheckCites?.unsureQuotes ?? []).filter(inScopeCite);
  const inScopeNoText = (cantCheckCites?.noTextQuotes ?? []).filter(inScopeCite);

  if (
    verdict === "supported" ||
    verdict === "contradicted" ||
    verdict === "overstated" ||
    verdict === "partly-supported"
  ) {
    const firstUnsure = inScopeUnsure[0];
    if (firstUnsure) {
      const stretches = unsureStretches(firstUnsure.quote, firstUnsure.unsure ?? []);
      return {
        reason: "unsure-word",
        detail: unsureWordsDetail(stretches),
        evidence: firstUnsure,
        versions: [{ documentId: firstUnsure.documentId, contentHash: firstUnsure.contentHash }],
      };
    }
    const firstNoText = inScopeNoText[0];
    if (firstNoText) {
      return {
        reason: "no-text",
        detail: null,
        evidence: firstNoText,
        versions: [{ documentId: firstNoText.documentId, contentHash: firstNoText.contentHash }],
      };
    }
  }

  if (verdict !== "supported" && verdict !== "contradicted") return undefined;
  if (cantCheckCites?.documentRemoved) {
    return { reason: "document-removed", detail: null, versions: [] };
  }
  const outOfScope = [
    ...item.evidence,
    ...(cantCheckCites?.unsureQuotes ?? []),
    ...(cantCheckCites?.noTextQuotes ?? []),
  ].find((citation) => !inScopeCite(citation) && !citedOutside(citation.documentId));
  if (outOfScope) {
    return {
      reason: "outside-scope",
      detail: outOfScope.documentName || null,
      ...(outOfScope.documentId ? { detailDocumentId: outOfScope.documentId } : {}),
      versions: [],
    };
  }
  return undefined;
}

const notCheckedFallback = (fallback: EvidenceFallback): ClaimCheckResult => ({
  verdict: "not-checked",
  reason: fallback.reason,
  detail: fallback.detail,
  ...(fallback.detailDocumentId ? { detailDocumentId: fallback.detailDocumentId } : {}),
  ...(fallback.evidence ? { evidence: fallback.evidence } : {}),
  versions: [...fallback.versions],
  excluded: [],
});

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
  { verdict, explanation, evidenceProblem }: JudgedSentence,
  evidence: readonly Citation[],
  libraryVersions: readonly CheckedVersion[],
  fallback?: EvidenceFallback,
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
