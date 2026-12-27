/** Why a sentence needs a look, as the check record says it. */
import { type ClaimCheckShown, type SentenceResult, workedOutOf } from "../../shared/claimChecks";
import {
  partReasonText,
  sentenceReasonText,
  unsupportedReasonText,
} from "../../shared/claimReason";
import { workingAddsUp } from "../../shared/plainFigures";
import type { ClaimCheckAttributes, ClaimCheckPart } from "../api";
import type { RecordDocument, RecordSources } from "./read";
import { gateOutsideScopeDetail, type WallGate } from "./wallGate";
import { withheldDocumentLabel } from "./withheldLabel";

/**
 * Reason text for a `not-checked` sentence or part in the check record: `kept-inside` never names
 * the Folder in a sent file (even if the mark was made earlier before a wall was lifted), while
 * `outside-scope` gates its Document detail through `gate`.
 */
export function notCheckedReasonText(
  shown: Extract<ClaimCheckShown, { state: "not-checked" }>,
  check: Pick<ClaimCheckAttributes, "parts" | "detail" | "detailDocumentId">,
  sources: Pick<RecordSources, "t" | "language" | "reach">,
  gate: WallGate,
  gateOutsideScope: boolean,
): string {
  if (shown.reason === "kept-inside") {
    return sources.reach != null
      ? sources.t("agents.check.reasonKeptInside")
      : withheldDocumentLabel(sources.t);
  }
  const gatedCheck =
    gateOutsideScope && shown.reason === "outside-scope"
      ? {
          ...check,
          detail: gateOutsideScopeDetail(shown.reason, check.detail, check.detailDocumentId, gate),
        }
      : check;
  return sentenceReasonText(sources.t, sources.language, shown, gatedCheck);
}

/** Reason text for a `not-checked` part in the check record. */
export function notCheckedPartReasonText(
  part: ClaimCheckPart,
  sources: Pick<RecordSources, "t" | "language" | "reach">,
  gate: WallGate,
): string | null {
  if (part.verdict === "not-checked" && part.reason === "kept-inside") {
    return sources.reach != null
      ? sources.t("agents.check.reasonKeptInside")
      : withheldDocumentLabel(sources.t);
  }
  const gatedPart =
    part.verdict === "not-checked" && part.reason === "outside-scope"
      ? {
          ...part,
          detail: gateOutsideScopeDetail(part.reason, part.detail, part.detailDocumentId, gate),
        }
      : part;
  return partReasonText(sources.t, sources.language, gatedPart);
}

/**
 * A Part's working line is shown in the record only when its arithmetic adds up over the quotes
 * of the Passages the record shows for that Part; otherwise it is withheld so figures from an
 * unstored walled Passage cannot enter the record (#3973).
 */
export function shownWorkedOut(
  part: ClaimCheckPart,
  evidence: RecordDocument | null,
  moreEvidence: readonly RecordDocument[],
): string | null {
  const worked = workedOutOf(part);
  if (worked === null) return null;
  const quotes = [evidence, ...moreEvidence].flatMap((doc) => (doc?.quote ? [doc.quote] : []));
  return workingAddsUp(worked, quotes) === true ? worked : null;
}

export function soleSentenceSays(
  check: ClaimCheckAttributes,
  shown: ClaimCheckShown,
  result: SentenceResult,
  solePart: ClaimCheckPart | null,
  hasStoredPassages: boolean,
  evidence: RecordDocument | null,
  moreEvidence: readonly RecordDocument[],
  sources: Pick<RecordSources, "t" | "language" | "reach">,
  gate: WallGate,
  hasReplaced: boolean,
): string | null {
  if (shown.state === "not-checked") {
    return notCheckedReasonText(shown, check, sources, gate, true);
  }
  if (result === "supported") return hasReplaced ? check.says : null;
  if (result === "contradicted") {
    return (
      check.says ??
      (solePart
        ? (partReasonText(sources.t, sources.language, solePart) ??
          shownWorkedOut(solePart, evidence, moreEvidence))
        : null)
    );
  }
  if (result === "unsupported" || result === "notFound" || result === "ownView") {
    const fromPart =
      solePart && solePart.verdict === "unsupported"
        ? partReasonText(sources.t, sources.language, solePart)
        : null;
    return (
      fromPart ??
      unsupportedReasonText(
        sources.t,
        sources.language,
        check.unsupported,
        result === "ownView",
        hasStoredPassages,
      ) ??
      check.says
    );
  }
  return check.says;
}
