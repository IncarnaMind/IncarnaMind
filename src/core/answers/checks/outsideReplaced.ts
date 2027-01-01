import { changeProblem, givenChange } from "../../../shared/claimChange";
import { boundedQuote } from "../../../shared/claimParts";
import { boxesIn } from "../../../shared/formAnswers";
import { isLibraryCitation } from "../../../shared/libraryFacts";
import { plainSpaces, wordsAsIn } from "../../../shared/plainSpaces";
import { cellChange } from "../../../shared/rowChange";
import type {
  Citation,
  CitationAttributes,
  ClaimChange,
  ClaimCheckAttributes,
  ClaimCheckResult,
} from "../../api";
import type { RetainVersion } from "../../documents/retention";
import type {
  ChangeNotKept,
  EvidenceUnkeptResult,
  JudgedSentence,
  JudgedVerdict,
  Worked,
} from "./judgedOutside";
import type { EndedUnkept } from "./leftOutCites";
import { otherwiseQuotesOf } from "./outsideResult";

export type OutsidePlannedAction<TLine> = {
  each: JudgedSentence;
  sentence: TLine;
  id: string;
} & (
  | { kind: "unmark" }
  | {
      kind: "unkept";
      mark: ClaimCheckAttributes;
      workbookItem: { sentenceIndex: number } | undefined;
      cite: EvidenceUnkeptResult["cite"];
      reason: string;
      why: EndedUnkept;
    }
  | {
      kind: "mark";
      mark: ClaimCheckAttributes;
      fullMark: ClaimCheckAttributes;
      result: ClaimCheckResult;
      replacedOutsideScope?: boolean;
      workbookItem: { sentenceIndex: number } | undefined;
      givenChangeVal: ReturnType<typeof changeOf>;
      versions: RetainVersion[];
    }
);

/** The verdicts a change is for: words of the sentence the quotes say otherwise of. */
const CHANGED: ReadonlySet<JudgedVerdict> = new Set([
  "overstated",
  "partly-supported",
  "contradicted",
]);

/**
 * The change a mark keeps, or why the one given isn't kept: one for a verdict that takes one, on a
 * sentence that isn't a chart, of the sentence's words only, whose words to change are in it once,
 * or in one of `cells`, those of the table row it stands for. "Yes" beside a ticked box is no
 * answer to write over: the box is.
 * None for a result that isn't checked: the agent is asked to report that sentence again anyway.
 */
export function changeOf(
  judged: JudgedSentence,
  result: ClaimCheckResult,
  text: string,
  chart: boolean,
  cells: readonly string[] | null,
  isChoice: (words: string) => boolean,
): { change: ClaimChange } | { notKept: ChangeNotKept } | null {
  const change = givenChange(judged.change);
  if (!change || result.verdict === "not-checked") return null;
  if (chart || !CHANGED.has(judged.verdict)) return { notKept: "takes-none" };
  const problem = changeProblem(change);
  if (problem) return { notKept: problem };
  const replace = plainSpaces(change.replace);
  const inText = (cells ?? [text]).some((words) => plainSpaces(words).includes(replace));
  if (!inText && boxesIn(change.replace) > 0 && isChoice(change.replace)) return { notKept: "box" };
  const placed = cells && cellChange(cells.map(plainSpaces), { ...change, replace });
  if (cells && !placed) return { notKept: "not-one-cell" };
  if (boxesIn(change.replace) === 0 && isChoice(placed?.cell ?? text)) return { notKept: "box" };
  const keptIn = (held: string) => ({
    change: { ...change, replace: wordsAsIn(held, change.replace) },
  });
  if (placed) return keptIn(cells[placed.at] ?? "");
  const plain = plainSpaces(text);
  const at = plain.indexOf(replace);
  return at >= 0 && at === plain.lastIndexOf(replace) ? keptIn(text) : { notKept: "not-once" };
}

const citationIdentityKey = (citation: Citation): string =>
  JSON.stringify([
    citation.documentId,
    citation.contentHash,
    citation.passageId,
    citation.pageFrom,
    citation.pageTo,
    boundedQuote(citation.quote),
  ]);

/**
 * When a `supported` report lists the same Citation in both `cites` and `replaced`, takes it out
 * of supporting `cites` first so it counts as `replaced` (#4376). Keeps `cites` as sent and drops
 * `replaced` if taking overlapping entries out would leave no supporting Citation.
 */
export function separateReplacedFromEvidence(
  verdict: JudgedVerdict,
  evidence: readonly Citation[],
  replaced: readonly Citation[] | undefined,
): { evidence: Citation[]; replaced: readonly Citation[] | undefined } {
  if (verdict !== "supported" || !replaced?.length) {
    return { evidence: [...evidence], replaced };
  }
  const replacedKeys = new Set(replaced.map(citationIdentityKey));
  const remaining = evidence.filter((citation) => !replacedKeys.has(citationIdentityKey(citation)));
  if (remaining.length === evidence.length) {
    return { evidence: [...evidence], replaced };
  }
  if (remaining.length === 0) {
    return { evidence: [...evidence], replaced: undefined };
  }
  return { evidence: remaining, replaced };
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
    const key = citationIdentityKey(citation);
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
      quote: boundedQuote(citation.quote),
      ...(citation.yourNoteAt !== undefined && { yourNoteAt: citation.yourNoteAt }),
      check: citation.check,
      checkReason: citation.checkReason,
    });
  }
  return kept;
}

export function attachOutsideMarkExtras(
  base: ClaimCheckAttributes,
  result: ClaimCheckResult,
  change: ClaimChange | null,
  confirmedOtherwise: readonly Citation[],
  scopedReplaced: readonly Citation[] | undefined,
  evidence: readonly Citation[],
  worked: Worked | null | undefined,
): ClaimCheckAttributes {
  const otherwise = otherwiseQuotesOf(result, confirmedOtherwise);
  const replaced = confirmedReplacedOf(result, scopedReplaced, [
    ...evidence,
    ...(worked?.ok ? worked.backing.evidence : []),
  ]);
  return {
    ...base,
    ...(change && { change }),
    ...(otherwise.length > 0 && { otherwise }),
    ...(replaced.length > 0 && { replaced }),
  };
}

export function finishOutsideMark(input: {
  base: ClaimCheckAttributes;
  confirmedItem: JudgedSentence;
  result: ClaimCheckResult;
  sentenceText: string;
  /** The cells of the table row the sentence stands for. */
  cells: readonly string[] | null;
  isChoice: (words: string) => boolean;
  chart: boolean;
  confirmedOtherwise: readonly Citation[];
  candidateReplaced: readonly Citation[] | undefined;
  evidence: readonly Citation[];
  worked: Worked | null | undefined;
}) {
  const givenChangeVal = changeOf(
    input.confirmedItem,
    input.result,
    input.sentenceText,
    input.chart,
    input.cells,
    input.isChoice,
  );
  const change = givenChangeVal && "change" in givenChangeVal ? givenChangeVal.change : null;
  const fullMark = attachOutsideMarkExtras(
    input.base,
    input.result,
    change,
    input.confirmedOtherwise,
    input.candidateReplaced,
    input.evidence,
    input.worked,
  );
  return { fullMark, givenChangeVal };
}
