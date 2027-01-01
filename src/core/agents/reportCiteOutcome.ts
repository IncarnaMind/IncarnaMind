import { isLibraryDocumentId } from "../../shared/libraryFacts";
import { onlyListNumber } from "../../shared/listNumbers";
import type {
  CantCheckCites,
  JudgedSentence,
  JudgedVerdict,
  Worked,
} from "../answers/checks/judgedOutside";
import type { Citation, CitationRecheck } from "../api";
import type { AgentCitation } from "./citations";
import { cantCheckCitationNow, foundCitationNow } from "./citedPlaces";
import type { PassageCiteResolve, PassagePlace } from "./passageCites";

export type ReportCiteOutcome =
  | { kind: "found"; citation: Citation; citations?: readonly Citation[] }
  | { kind: "unsure-word"; citation: Citation; unsure: readonly string[] }
  | { kind: "no-text"; citation: Citation }
  | { kind: "document-removed" }
  | { kind: "changed"; document: string | null; documentId: string | null }
  | { kind: "unknown" }
  | { kind: "not-found"; document?: string | null; documentId?: string | null };

export interface LiveHandleLookup {
  readonly status: "found" | "cant-check" | "not-found" | "changed" | "unknown";
  readonly citation: Citation | null;
  readonly document: string | null;
  readonly documentId: string | null;
}

/** Maps a resolved `[:P.Sxx]` sentence handle into its `report_check` lookup outcome (#4346). */
export function outcomeFromLiveHandle(
  resolved: LiveHandleLookup,
  inspectDeletedPlace: () => PassagePlace | undefined,
  liveDocIds: ReadonlySet<string>,
): ReportCiteOutcome {
  if (resolved.status === "found" && resolved.citation) {
    return { kind: "found", citation: resolved.citation };
  }
  if (resolved.status === "changed") {
    return { kind: "changed", document: resolved.document, documentId: resolved.documentId };
  }
  if (resolved.status === "cant-check" && resolved.citation) {
    if (resolved.citation.checkReason === "unsure-word") {
      return {
        kind: "unsure-word",
        citation: resolved.citation,
        unsure: resolved.citation.unsure ?? [],
      };
    }
    if (
      resolved.citation.checkReason === "no-text" ||
      resolved.citation.checkReason === "picture"
    ) {
      return { kind: "no-text", citation: resolved.citation };
    }
    if (resolved.citation.checkReason === "document-removed") {
      return { kind: "document-removed" };
    }
    return { kind: "not-found" };
  }
  if (resolved.status === "not-found") {
    return { kind: "not-found", document: resolved.document, documentId: resolved.documentId };
  }
  // A deleted Document was once in scope for this handle; a live unshared Document stays unknown.
  const place = inspectDeletedPlace();
  if (place && !liveDocIds.has(place.documentId)) return { kind: "document-removed" };
  return { kind: "unknown" };
}

/** A quote that is only a clause's number is no Citation of what the clause says (#5125). */
export function saysSomething(outcome: ReportCiteOutcome): ReportCiteOutcome {
  if (outcome.kind !== "found") return outcome;
  const quotes = outcome.citations ?? [outcome.citation];
  return quotes.every(({ quote }) => quote && onlyListNumber(quote))
    ? { kind: "unknown" }
    : outcome;
}

/** Extracts the stored `PassagePlace` from a handle lookup so deleted Documents can be distinguished. */
export function placeOfResolve(looked: PassageCiteResolve): PassagePlace | undefined {
  return looked.status === "unknown" ? undefined : looked.place;
}

/** Maps a kept `[cite:…]` token into its `report_check` lookup outcome (#4346). */
export function outcomeFromKeptToken(
  kept: AgentCitation | null,
  usableInScope: boolean,
  notCited: boolean,
  liveById: ReadonlyMap<string, { name?: string }>,
  recheck: (citation: AgentCitation) => CitationRecheck,
): ReportCiteOutcome {
  if (!kept) return { kind: "unknown" };
  const liveDoc = liveById.get(kept.documentId);
  if (!liveDoc) {
    return isLibraryDocumentId(kept.documentId)
      ? { kind: "not-found" }
      : { kind: "document-removed" };
  }
  const { documentId } = kept;
  // One no longer shared goes by the name the AI was given with the Citation, never a newer one.
  const documentName = (usableInScope ? liveDoc.name : null) ?? kept.documentName;
  const notFound: ReportCiteOutcome = { kind: "not-found", document: documentName, documentId };
  if (!usableInScope || notCited) return notFound;
  const now = recheck(kept);
  const found = foundCitationNow(kept, now);
  if (found) return { kind: "found", citation: found };
  if (now.check === "cant-check" && now.checkReason === "document-removed") {
    return { kind: "document-removed" };
  }
  const cantCheck = cantCheckCitationNow(kept, now, documentName);
  if (cantCheck) {
    return cantCheck.checkReason === "unsure-word"
      ? { kind: "unsure-word", citation: cantCheck, unsure: cantCheck.unsure ?? [] }
      : { kind: "no-text", citation: cantCheck };
  }
  if (now.contentHash !== null && now.contentHash !== kept.contentHash) {
    return { kind: "changed", document: documentName, documentId };
  }
  return notFound;
}

/** The Documents of quotes that weren't kept: changed since, or not found where they were cited. */
export const droppedCitesOf = (
  outcomes: readonly ReportCiteOutcome[],
): NonNullable<JudgedSentence["dropped"]> =>
  outcomes.flatMap((each) =>
    (each.kind === "changed" || each.kind === "not-found") && each.documentId
      ? [{ documentId: each.documentId, documentName: each.document ?? "" }]
      : [],
  );

function unresolvedRetryProblem(list: readonly ReportCiteOutcome[], includeUnknown = true) {
  const changedDocs = [
    ...new Set(
      list.flatMap((item) => (item.kind === "changed" && item.document ? [item.document] : [])),
    ),
  ];
  if (list.some((item) => item.kind === "changed")) {
    return { problem: "changed-cite" as const, changedDocs };
  }
  if (includeUnknown && list.some((item) => item.kind === "unknown")) {
    return { problem: "unknown-cite" as const, changedDocs };
  }
  return null;
}

function cantCheckFrom(list: readonly ReportCiteOutcome[]): CantCheckCites | undefined {
  const unsureQuotes = list.flatMap((item) => (item.kind === "unsure-word" ? [item.citation] : []));
  const noTextQuotes = list.flatMap((item) => (item.kind === "no-text" ? [item.citation] : []));
  const documentRemoved = list.some((item) => item.kind === "document-removed");
  if (unsureQuotes.length === 0 && noTextQuotes.length === 0 && !documentRemoved) return undefined;
  return {
    ...(unsureQuotes.length > 0 && { unsureQuotes }),
    ...(noTextQuotes.length > 0 && { noTextQuotes }),
    ...(documentRemoved && { documentRemoved: true }),
  };
}

export interface ClassifiedReportEvidence {
  readonly evidence: readonly Citation[];
  readonly worked: Worked | null | undefined;
  readonly evidenceProblem?: JudgedSentence["evidenceProblem"];
  readonly replacedUnconfirmed?: boolean;
  readonly cantCheckCites?: CantCheckCites;
  readonly changedDocs: readonly string[];
  readonly suppressWorkingProblem: boolean;
  readonly suppressRunProblem: boolean;
}

/**
 * Classifies one reported sentence's cite and working lookup outcomes so `judgedOutside` and
 * `outsideResult` preserve `unsure-word`, `no-text`, `document-removed`, and `changed-cite` (#4346).
 */
export function classifyReportEvidence(input: {
  readonly verdict: JudgedVerdict;
  readonly cited: readonly Citation[];
  readonly outcomes: readonly ReportCiteOutcome[];
  readonly replacedOutcomes?: readonly ReportCiteOutcome[];
  readonly replacedMalformed?: boolean;
  readonly workingOutcomes: readonly { outcome: ReportCiteOutcome; isHandle: boolean }[];
  readonly workingFailed: boolean;
  readonly run: Worked | null | undefined;
}): ClassifiedReportEvidence {
  const { verdict, cited, outcomes, workingOutcomes, workingFailed, run } = input;
  const decisive = verdict === "supported" || verdict === "contradicted";
  const quoteDependent = verdict === "overstated" || verdict === "partly-supported";

  // A working whose input is unsure-word, no-text or document-removed cannot settle on other cites.
  if (decisive && workingFailed) {
    const workingAll = workingOutcomes.map((item) => item.outcome);
    const workingCantCheck = cantCheckFrom(workingAll);
    if (workingCantCheck) {
      return {
        evidence: [],
        worked: undefined,
        cantCheckCites: workingCantCheck,
        changedDocs: [],
        suppressWorkingProblem: true,
        suppressRunProblem: false,
      };
    }
    // Keep workedFrom's per-input error for unknown [cite:…] tokens; handles and changed cites use retry guidance.
    const workingRetry =
      unresolvedRetryProblem(workingAll, false) ??
      unresolvedRetryProblem(
        workingOutcomes.filter((item) => item.isHandle).map((item) => item.outcome),
      );
    if (workingRetry) {
      return {
        evidence: cited,
        worked: run,
        evidenceProblem: workingRetry.problem,
        changedDocs: workingRetry.changedDocs,
        suppressWorkingProblem: true,
        suppressRunProblem: false,
      };
    }
  }

  if (decisive && run && !run.ok && run.reason === "number-not-worked-out") {
    const runCantCheck = cantCheckFrom(outcomes);
    if (runCantCheck) {
      return {
        evidence: [],
        worked: undefined,
        cantCheckCites: runCantCheck,
        changedDocs: [],
        suppressWorkingProblem: false,
        suppressRunProblem: true,
      };
    }
    const runRetry = unresolvedRetryProblem(outcomes);
    if (runRetry) {
      return {
        evidence: cited,
        worked: run,
        evidenceProblem: runRetry.problem,
        changedDocs: runRetry.changedDocs,
        suppressWorkingProblem: false,
        suppressRunProblem: true,
      };
    }
  }

  const cantCheck = cantCheckFrom(outcomes);

  if (decisive && cited.length === 0 && run === undefined) {
    if (outcomes.length === 0) {
      return {
        evidence: cited,
        worked: run,
        evidenceProblem: "no-cite",
        changedDocs: [],
        suppressWorkingProblem: false,
        suppressRunProblem: false,
      };
    }
    if (cantCheck) {
      return {
        evidence: cited,
        worked: run,
        cantCheckCites: cantCheck,
        changedDocs: [],
        suppressWorkingProblem: false,
        suppressRunProblem: false,
      };
    }
    if (!outcomes.some((item) => item.kind === "not-found")) {
      const retry = unresolvedRetryProblem(outcomes);
      if (retry) {
        return {
          evidence: cited,
          worked: run,
          evidenceProblem: retry.problem,
          changedDocs: retry.changedDocs,
          suppressWorkingProblem: false,
          suppressRunProblem: false,
        };
      }
    }
  }

  if (verdict === "supported") {
    const replacedOutcomes = input.replacedOutcomes ?? [];
    const replacedRetry = unresolvedRetryProblem(replacedOutcomes);
    if (replacedRetry) {
      return {
        evidence: cited,
        worked: run,
        evidenceProblem: replacedRetry.problem,
        changedDocs: replacedRetry.changedDocs,
        suppressWorkingProblem: false,
        suppressRunProblem: false,
      };
    }
    if (
      input.replacedMalformed === true ||
      replacedOutcomes.some((item) => item.kind !== "found")
    ) {
      return {
        evidence: cited,
        worked: run,
        replacedUnconfirmed: true,
        changedDocs: [],
        suppressWorkingProblem: false,
        suppressRunProblem: false,
      };
    }
  }

  return {
    evidence: cited,
    worked: run,
    ...((decisive || quoteDependent) && cantCheck && { cantCheckCites: cantCheck }),
    changedDocs: [],
    suppressWorkingProblem: false,
    suppressRunProblem: false,
  };
}
