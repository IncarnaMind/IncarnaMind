/**
 * Plain-language wording for why a sentence was marked Not checked or Unsupported, shared by the
 * Note's cards (`src/renderer/src/cost.ts`, `ClaimPartRows.tsx`) and the exported check record
 * (`src/core/checkRecord/`).
 */
import type {
  ClaimCheckAttributes,
  ClaimCheckFailure,
  Money,
  UnsupportedReason,
} from "../core/api";
import type { Language } from "../core/language";
import { absenceBesideFact, type ClaimCheckShown } from "./claimChecks";
import { type MessageKey, type MessageParams, translate } from "./i18n";
import { citationLocation, formatLocation } from "./locations";
import { budgetStopOf } from "./readBudget";
import { signWordOf } from "./signWord";
import { readingText, twoReadingsOf } from "./twoReadings";
import { unreadFiguresOf } from "./unreadFigures";

type Translate = (key: MessageKey, params?: MessageParams) => string;

const CENT = 0.01;

/**
 * An amount in its currency, in cents, wherever the app shows money: one under a cent reads
 * "under $0.01" (不到 $0.01), as "$0.01" would overstate it and "$0.00" call it free (#1554).
 * Each currency has its one symbol in every language: "$", never "US$", and "¥".
 */
export function formatMoney({ amount, currency }: Money, language: Language): string {
  const shown = (value: number) =>
    new Intl.NumberFormat(language, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: value === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(value);
  return amount > 0 && amount < CENT
    ? translate(language, "cost.underCent", { amount: shown(CENT) })
    : shown(amount);
}

/** A line that begins with an amount, its first letter in capitals: "Under $0.01 so far". */
export const atLineStart = (text: string): string =>
  text.charAt(0).toLocaleUpperCase() + text.slice(1);

/**
 * What a check's reason says (`claim.reason.*`): a whole read stopped at its budget says what it
 * spent, kept in `detail`, or that it stopped there when the detail can't be read. Figures that
 * couldn't be read name the Document and the place kept in `detail`; any other reason says its
 * `detail` as it is.
 */
export function reasonText(
  t: Translate,
  language: Language,
  reason: ClaimCheckFailure,
  detail: string | null,
  params: MessageParams = {},
): string {
  if (reason === "figures-not-read") return figuresNotReadText(t, detail);
  if (reason === "two-readings") return twoReadingsText(t, language, detail);
  if (reason === "sign-word") return signWordText(t, detail);
  if (reason === "failed") {
    const trimmed = detail?.trim() ?? "";
    return trimmed === ""
      ? t("claim.reason.failed.unknown")
      : t("claim.reason.failed", { detail: trimmed, ...params });
  }
  if (reason !== "read-budget")
    return t(`claim.reason.${reason}`, { detail: detail ?? "", ...params });
  const stop = budgetStopOf(detail);
  return stop
    ? t("claim.reason.read-budget", { spent: atLineStart(formatMoney(stop.spent, language)) })
    : t("claim.reason.read-budget.unknown");
}

/** A Not checked sentence's line: what was checked, when only what it says is missing went unread beside a Supported part. */
export function sentenceReasonText(
  t: Translate,
  language: Language,
  shown: Extract<ClaimCheckShown, { state: "not-checked" }>,
  check: Pick<ClaimCheckAttributes, "parts" | "detail">,
  params: MessageParams = {},
): string {
  return absenceBesideFact(check, shown)
    ? t("claim.absenceBesideFact")
    : reasonText(t, language, shown.reason, check.detail, params);
}

/**
 * Plain-language reason stored on an Unsupported or Own view mark, in the same wording the card
 * shows (`ClaimPartRows.partReason`); null when none was recorded.
 */
export function unsupportedReasonText(
  t: Translate,
  language: Language,
  unsupported: UnsupportedReason | null | undefined,
  ownView: boolean,
  hasPassages: boolean,
): string | null {
  if (ownView) {
    const text = unsupported?.reason?.trim();
    if (text) return text;
    return hasPassages ? null : t("claim.ownView.nothing");
  }
  if (!unsupported) return null;
  if (unsupported.kind === "forecast-certainty") return t("claim.forecast");
  if (unsupported.kind === "unbacked-cause") return t("claim.unbackedCause");
  if (unsupported.kind === "units" && unsupported.units) {
    return t(
      unsupported.units === "another"
        ? "claim.unsupported.unitsDiffer"
        : "claim.unsupported.unitsNotGiven",
    );
  }
  if (unsupported.kind === "sign") return t("claim.unsupported.signDiffers");
  const trimmed = unsupported.reason?.trim() ?? "";
  if (unsupported.unconfirmed) {
    return [t("claim.unsupported.notConfirmed"), trimmed]
      .filter(Boolean)
      .join(language === "zh-CN" ? "" : " ");
  }
  if (trimmed !== "") return trimmed;
  if (unsupported.covered && unsupported.uncovered) {
    return t("claim.unsupported.documentsCover", {
      covered: unsupported.covered,
      uncovered: unsupported.uncovered,
    });
  }
  return null;
}

function signWordText(t: Translate, detail: string | null): string {
  const found = signWordOf(detail);
  return found
    ? t("claim.reason.sign-word", { amount: found.shown, word: found.word })
    : t("claim.reason.sign-word.unknown");
}

function twoReadingsText(t: Translate, language: Language, detail: string | null): string {
  const figure = twoReadingsOf(detail);
  const [first, second] = figure?.readings ?? [];
  if (!figure || !first || !second) return t("claim.reason.two-readings.unknown");
  return t("claim.reason.two-readings", {
    shown: figure.shown,
    first: readingText(language, first),
    second: readingText(language, second),
  });
}

function figuresNotReadText(t: Translate, detail: string | null): string {
  const place = unreadFiguresOf(detail);
  if (!place) return t("claim.reason.figures-not-read.unknown");
  const location = citationLocation(place);
  return location
    ? t("claim.reason.figures-not-read", {
        document: place.documentName,
        location: formatLocation(location, t),
      })
    : t("claim.reason.figures-not-read.whole", { document: place.documentName });
}
