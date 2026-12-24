import type { ClaimCheckAttributes, WholeRead } from "../../../core/api";
import { inDifferentLanguages } from "../../../core/documents/textLanguage";
import type { Language } from "../../../core/language";
import type { Translate } from "../../../shared/locations";
import { type CardPart, partReason } from "./ClaimPartRows";

export interface CardProblemLine {
  text: string;
  testId: string;
}

export interface CardProblemInput {
  t: Translate;
  language: Language;
  check: ClaimCheckAttributes;
  state: string;
  reason: string | null;
  lineAction: boolean;
  sentenceStopped: boolean;
  partsShown: boolean;
  soleRow: CardPart | null;
  stale: boolean;
  lookedIn: string;
  pickRead: WholeRead | null | undefined;
  replacedExplanation: string | null;
  ownView: boolean;
  differs: boolean;
  fixes: boolean;
  covers: unknown;
  unconfirmed: unknown;
  ownWorkings: boolean;
  decisionMissing: boolean;
  nothingFound: boolean;
}

/**
 * What the AI says a supported sentence's quote states, where the quote is in another language
 * than the sentence (#5125). Any other explanation of a supported sentence isn't shown.
 */
function quoteInItsWords({ check, state, soleRow }: CardProblemInput): string | null {
  const says = (soleRow?.part.says ?? check.says)?.trim();
  if (state !== "supported" || !says || inDifferentLanguages(says, check.text)) return null;
  const quotes = soleRow ? soleRow.part.evidence : [check.evidence];
  return quotes.some((each) => inDifferentLanguages(each?.quote ?? "", check.text)) ? says : null;
}

/** Resolves the single explanation or reason line shown beneath a sentence check card's badge. */
export function claimCardProblem(input: CardProblemInput): CardProblemLine | null {
  const { t, language, check, state, reason, soleRow } = input;
  const supportedSays = input.replacedExplanation ?? quoteInItsWords(input);
  if (reason !== null) {
    return input.lineAction || input.sentenceStopped
      ? null
      : { text: reason, testId: "claim-reason" };
  }
  if (input.partsShown) return null;
  if (soleRow) {
    const why = partReason(t, language, soleRow, {
      stale: input.stale,
      lookedIn: input.lookedIn,
      read: input.pickRead ?? undefined,
    });
    if (why) return { text: why, testId: "claim-part-reason" };
    return supportedSays ? { text: supportedSays, testId: "claim-says" } : null;
  }
  if (state === "contradicted" && check.says) {
    return { text: check.says, testId: "claim-says" };
  }
  if (supportedSays) {
    return { text: supportedSays, testId: "claim-says" };
  }
  if (input.ownView) {
    return {
      text: check.unsupported?.reason || t("claim.ownView.nothing"),
      testId: "claim-own-view-why",
    };
  }
  if (
    state === "unsupported" &&
    !input.differs &&
    !input.fixes &&
    !input.covers &&
    !input.unconfirmed &&
    !input.ownWorkings &&
    !input.decisionMissing &&
    (check.unsupported?.reason || (check.unsupported?.found && !input.nothingFound))
  ) {
    const text =
      (check.unsupported?.kind === "units" && check.unsupported.units
        ? t(
            check.unsupported.units === "another"
              ? "claim.unsupported.unitsDiffer"
              : "claim.unsupported.unitsNotGiven",
          )
        : check.unsupported?.kind === "sign"
          ? t("claim.unsupported.signDiffers")
          : check.unsupported?.reason) || t("claim.unsupported.noReason");
    return { text, testId: "claim-why" };
  }
  return null;
}
