/**
 * Workbook and CSV not-found separation: when more than half of a workbook's or CSV file's judged
 * cells found nothing in the Documents, cells headed Not found are counted apart from what needs a
 * look so contradicted or wrong cells do not drown in uncovered rows.
 */
import type { ClaimCheckAttributes } from "../core/api";
import type { Language } from "../core/language";
import { type ClaimCheckShown, foundElsewhere } from "./claimChecks";
import { claimHeadStateKey } from "./claimReason";
import type { MessageKey, MessageParams } from "./i18n";
import type { CheckRow, CountedSentence, NoteHealth } from "./noteHealth";
import type { Verification } from "./verification";

/** A row of the check record: a card row, or Not-found cells counted apart in an uncovered table. */
export type SentenceRow = CheckRow | "notFound";

/** Whether a checked file is a workbook or CSV whose Not-found cells can be counted apart. */
export const isTabularDocument = (
  verification: Verification | null | undefined,
  kind?: string | null,
): boolean => Boolean(verification?.workbook) || kind === "xlsx" || kind === "csv";

/** Whether `verification` checks a workbook or CSV, looking up the Document's kind when needed. */
export const isTabularFile = (
  verification: Verification | null | undefined,
  documents?: readonly { id: string; kind?: string }[] | null,
): boolean =>
  isTabularDocument(
    verification,
    verification ? documents?.find((each) => each.id === verification.documentId)?.kind : undefined,
  );

/**
 * Matches `coverageOf` in `editor/claimChecks.ts`: true when at least two cells got a verdict
 * (supported, contradicted, or unsupported) and more than half of them were unsupported.
 */
export const mostlyUncoveredCounts = (
  supported: number,
  contradicted: number,
  unsupported: number,
): boolean => {
  const checked = supported + contradicted + unsupported;
  return checked >= 2 && unsupported * 2 > checked;
};

/** Whether a check's card is headed Not found (`claimHeadStateKey === "claim.state.notFound"`). */
export function headedNotFound(
  shown: ClaimCheckShown,
  check: ClaimCheckAttributes,
  citations: number,
): boolean {
  return (
    shown.state === "unsupported" &&
    claimHeadStateKey(shown, check, citations) === "claim.state.notFound"
  );
}

/** Whether a counted sentence is a covered cell headed Not found with no missing Citation quote. */
export const isNotFoundCell = (
  sentence: Pick<CountedSentence, "claim" | "citations" | "state">,
): boolean =>
  sentence.state.kind === "covered" &&
  sentence.claim !== null &&
  sentence.citations.every((citation) => citation.check !== "not-found") &&
  headedNotFound(sentence.claim.shown, sentence.claim.check, sentence.citations.length);

/**
 * Moves Not-found cells out of `lookClaims` and `unsupported` into `notFoundClaims` when counting
 * a workbook or CSV file where more than half of judged verdicts found nothing.
 */
export function separateWorkbookNotFound(
  health: NoteHealth,
  notFoundAt: readonly number[],
  tabular: boolean,
): NoteHealth {
  if (!tabular || notFoundAt.length === 0) return health;
  if (
    !mostlyUncoveredCounts(
      health.supported + health.notYetCited.length,
      health.contradicted.length,
      health.unsupported.length,
    )
  )
    return health;
  const apart = new Set(notFoundAt);
  health.lookClaims = health.lookClaims.filter((pos) => !apart.has(pos));
  health.unsupported = health.unsupported.filter((pos) => !apart.has(pos));
  health.notFoundClaims = [...apart].sort((a, b) => a - b);
  return health;
}

/**
 * Moves Not-found rows in a check record from `"look"` to `"notFound"` when counting a workbook
 * or CSV file where more than half of judged verdicts found nothing.
 */
export function splitRecordNotFound<Item extends { row: SentenceRow | null }>(
  items: readonly Item[],
  notFoundIndices: readonly number[],
  counts: { supported: number; contradicted: number; unsupported: number },
  tabular: boolean,
): void {
  if (!tabular || notFoundIndices.length === 0) return;
  if (!mostlyUncoveredCounts(counts.supported, counts.contradicted, counts.unsupported)) return;
  for (const index of notFoundIndices) {
    const item = items[index];
    if (item && item.row === "look") item.row = "notFound";
  }
}

/** Tracks judged verdicts and Not-found cells while walking a check record, then splits if uncovered. */
export function createRecordNotFoundTracker() {
  const verdicts = { supported: 0, contradicted: 0, unsupported: 0 };
  const notFoundIndices: number[] = [];
  return {
    observe(
      index: number,
      sentence: Pick<CountedSentence, "claim" | "citations" | "state">,
      shown: ClaimCheckShown,
      check: ClaimCheckAttributes,
    ) {
      if (shown.state === "supported" || foundElsewhere({ shown, check })) verdicts.supported++;
      else if (shown.state === "contradicted") verdicts.contradicted++;
      else if (shown.state === "unsupported") verdicts.unsupported++;
      if (isNotFoundCell(sentence)) notFoundIndices.push(index);
    },
    apply<Item extends { row: SentenceRow | null }>(
      items: readonly Item[],
      verification: Verification | null | undefined,
      documents: readonly { id: string; kind?: string }[],
    ) {
      splitRecordNotFound(items, notFoundIndices, verdicts, isTabularFile(verification, documents));
    },
  };
}

/** Neutral label for Not-found cells when nothing else needs a look ("994 not found"). */
export const notFoundCountWords = (
  count: number,
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string =>
  t(count === 1 ? "health.state.notFound.one" : "health.state.notFound", {
    count: new Intl.NumberFormat(language).format(count),
  });

/** Resting label for a checked item: its Not-found count when separated, else "Checked". */
export const checkedHeadlineWord = (
  notFound: number | undefined,
  time: string,
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string =>
  notFound
    ? notFoundCountWords(notFound, t, language)
    : time === ""
      ? t("health.state.checked.noTime")
      : t("health.state.checked", { time });
