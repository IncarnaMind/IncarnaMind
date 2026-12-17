import { partCitations, restsOnPassage } from "../../shared/claimParts";
import { partQuotes } from "../../shared/claimReason";
import { keptQuotes } from "../../shared/scanConfirmed";
import type { CitationAttributes, ClaimCheckAttributes, ClaimCheckPart } from "../api";

/** A quote a mark shows, and whether it shows the whole of its Passage: what a wall weighs. */
export interface PassageCandidate {
  citation: Partial<CitationAttributes>;
  wholePassage: boolean;
}

export function candidatesOfPart(part: ClaimCheckPart): PassageCandidate[] {
  const wholePassage = part.restsOnPassage === true;
  const candidates: PassageCandidate[] = [];
  for (const citation of partQuotes(part)) candidates.push({ citation, wholePassage });
  if (part.unsupported?.quoted) {
    candidates.push({ citation: part.unsupported.quoted, wholePassage });
  }
  for (const citation of partCitations(part)) {
    candidates.push({ citation, wholePassage: false });
  }
  for (const choice of part.correction?.choices ?? []) {
    candidates.push({ citation: choice.evidence, wholePassage: false });
  }
  return candidates;
}

export function soleCandidates(
  check: ClaimCheckAttributes,
  solePart: ClaimCheckPart | null,
): PassageCandidate[] {
  const wholePassage = restsOnPassage(check) || solePart?.restsOnPassage === true;
  const candidates: PassageCandidate[] = [];
  if (check.evidence) candidates.push({ citation: check.evidence, wholePassage });
  if (check.unsupported?.quoted) {
    candidates.push({ citation: check.unsupported.quoted, wholePassage });
  }
  if (solePart) candidates.push(...candidatesOfPart(solePart));
  for (const choice of check.correction?.choices ?? []) {
    candidates.push({ citation: choice.evidence, wholePassage: false });
  }
  for (const input of check.calculation?.figure.inputs ?? []) {
    candidates.push({ citation: input.citation, wholePassage: false });
    if (input.unitStatement) {
      candidates.push({ citation: input.unitStatement.citation, wholePassage: false });
    }
  }
  for (const citation of keptQuotes(check)) candidates.push({ citation, wholePassage: false });
  return candidates;
}
