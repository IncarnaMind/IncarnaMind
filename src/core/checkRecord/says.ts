/** Why a sentence needs a look, as the check record says it. */
import { type ClaimCheckShown, type SentenceResult, workedOutOf } from "../../shared/claimChecks";
import {
  partReasonText,
  sentenceReasonText,
  unsupportedReasonText,
} from "../../shared/claimReason";
import type { MessageKey } from "../../shared/i18n";
import { onlyOwnWorkings } from "../../shared/ownWorkings";
import { workingAddsUp } from "../../shared/plainFigures";
import type { ClaimCheckAttributes, ClaimCheckPart } from "../api";
import type { Translator } from "./labels";
import type { RecordDocument, RecordSources } from "./read";
import { gateOutsideScopeDetail, type WallGate } from "./wallGate";
import { withheldDocumentLabel } from "./withheldLabel";

const READER_KEYS: Partial<Record<MessageKey, MessageKey>> = {
  "claim.unsupported.documentsCover": "export.comment.sentence.documentsCover",
  "claim.unsupported.dontMention": "checkRecord.unsupported.dontMention",
  "claim.recheck.library": "checkRecord.recheck.library",
  "claim.recheck.reach": "checkRecord.recheck.reach",
  "claim.reason.absence-other-document": "checkRecord.reason.absence-other-document",
  "claim.reason.absence-unconfirmed": "checkRecord.reason.absence-unconfirmed",
  "claim.reason.consent-revoked": "checkRecord.reason.consent-revoked",
  "claim.reason.cost-cap": "checkRecord.reason.cost-cap",
  "claim.reason.no-evidence": "checkRecord.reason.no-evidence",
  "claim.reason.no-quote": "checkRecord.reason.no-quote",
  "claim.reason.number-not-worked-out": "checkRecord.reason.number-not-worked-out",
  "claim.reason.number-unquoted": "checkRecord.reason.number-unquoted",
  "claim.reason.other-cell": "checkRecord.reason.other-cell",
  "claim.reason.unread": "checkRecord.reason.unread",
};

/**
 * Wraps a translator for an exported file read by someone else (check record or Word comment),
 * replacing second-person card strings ("your Documents", "your AI", "your Library") with
 * reader-safe wording (#5017).
 */
export const forExternalReader =
  (t: Translator): Translator =>
  (key, params) =>
    t(READER_KEYS[key] ?? key, params);

/** Third-person re-check reason for a `needs-recheck` row in an exported check record. */
export const recheckReasonText = (
  why: Extract<ClaimCheckShown, { state: "needs-recheck" }>["why"],
  t: Translator,
): string => forExternalReader(t)(`claim.recheck.${why}`);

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
  return sentenceReasonText(forExternalReader(sources.t), sources.language, shown, gatedCheck);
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
  return partReasonText(forExternalReader(sources.t), sources.language, gatedPart);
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
  const readerT = forExternalReader(sources.t);
  if (shown.state === "not-checked") {
    return notCheckedReasonText(shown, check, sources, gate, true);
  }
  if (shown.state === "needs-recheck") return recheckReasonText(shown.why, sources.t);
  if (result === "changed") return null;
  if (result === "supported") {
    const base = hasReplaced ? check.says : null;
    if (check.citedCaseUnchecked) {
      return [base, readerT("export.comment.sentence.citedCaseUnchecked")]
        .filter(Boolean)
        .join(" ");
    }
    return base;
  }
  if (result === "contradicted") {
    return (
      check.says ??
      (solePart
        ? (partReasonText(readerT, sources.language, solePart) ??
          shownWorkedOut(solePart, evidence, moreEvidence))
        : null)
    );
  }
  if (result === "unsupported" || result === "notFound" || result === "ownView") {
    if (onlyOwnWorkings(shown, check)) return readerT("checkRecord.ownWorkings");
    const fromPart =
      solePart && solePart.verdict === "unsupported"
        ? partReasonText(readerT, sources.language, solePart)
        : null;
    const base =
      fromPart ??
      unsupportedReasonText(
        readerT,
        sources.language,
        check.unsupported,
        result === "ownView",
        hasStoredPassages,
      ) ??
      check.says ??
      (result === "unsupported" && check.evidence !== null
        ? readerT("checkRecord.unsupported.differs")
        : null);
    if (check.citedCaseUnchecked) {
      return [base, readerT("export.comment.sentence.citedCaseUnchecked")]
        .filter(Boolean)
        .join(" ");
    }
    return base;
  }
  return null;
}
