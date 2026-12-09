/**
 * Plain-language verdict words and reasons for checked sentences and their parts, shared by the
 * Note's cards (`src/renderer/src/unsupportedFixes.ts`, `ClaimPartRows.tsx`, `cost.ts`) and the
 * exported check record (`src/core/checkRecord/`).
 */
import type {
  CitationAttributes,
  ClaimCheckAttributes,
  ClaimCheckFailure,
  ClaimCheckPart,
  Money,
  UnsupportedReason,
} from "../core/api";
import type { Language } from "../core/language";
import {
  absenceBesideFact,
  type ClaimCheckShown,
  claimMarkState,
  foundElsewhere,
  namedReason,
  partFoundNothing,
  saysNotFound,
  workedOutOf,
} from "./claimChecks";
import { isOwnView } from "./claimParts";
import { cardRows } from "./claimRows";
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
  if (reason === "outside-scope" || reason === "beyond-reach" || reason === "signed-out") {
    const trimmed = detail?.trim() ?? "";
    return trimmed === ""
      ? t(`claim.reason.${reason}.unnamed`)
      : t(`claim.reason.${reason}`, { detail: trimmed, ...params });
  }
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

export type HeadVerdictWord = "overstated" | "partly-supported" | "units-may-differ";

/**
 * The specific head verdict word for an unsupported sentence, taken strictly from
 * `claimHeadStateKey` (matching `checkStateKey` on the Note's card). Never inspects parts.
 */
export function headUnsupportedWord(
  shown: ClaimCheckShown,
  check: ClaimCheckAttributes,
  citations: number,
): HeadVerdictWord | null {
  if (shown.state === "kept") return null;
  const key = claimHeadStateKey(shown, check, citations);
  if (key === "claim.state.overstated") return "overstated";
  if (key === "claim.state.partly-supported") return "partly-supported";
  if (key === "claim.state.unitsMayDiffer") return "units-may-differ";
  return null;
}

/**
 * The card's head state key for a checked sentence, shared by `checkStateKey` in the card and
 * the check record. Reads only the top-level mark (`check.unsupported`), never child parts.
 */
export function claimHeadStateKey(
  shown: Exclude<ClaimCheckShown, { state: "kept" }>,
  check: ClaimCheckAttributes,
  citations: number,
  markState: Exclude<ClaimCheckShown, { state: "kept" }>["state"] | "unsupported" = claimMarkState(
    shown.state,
    check,
  ),
): MessageKey {
  const named = shown.state === "unsupported" ? namedReason(check.unsupported) : null;
  if (named && markState === shown.state) return `claim.state.${named}`;
  return markState !== shown.state
    ? "claim.state.recordCite"
    : foundElsewhere({ shown, check })
      ? "claim.state.notYetCited"
      : saysNotFound(shown, check, citations)
        ? "claim.state.notFound"
        : shown.state === "unsupported" && check.unsupported?.kind === "units"
          ? "claim.state.unitsMayDiffer"
          : shown.state === "supported" && (check.parts ?? []).some(workedOutOf)
            ? "claim.state.workedOut"
            : `claim.state.${shown.state}`;
}

/** A part row's stored quotes: an own view's keep its first quoted fact beside its evidence (#3322). */
export const partQuotes = (part: ClaimCheckPart): readonly CitationAttributes[] =>
  isOwnView(part) && part.unsupported?.quoted
    ? [part.unsupported.quoted, ...part.evidence]
    : part.evidence;

/** The rows a multi-part sentence lists under its head, or null when the sentence is shown as one row. */
export function sentencePartRows(
  check: Pick<ClaimCheckAttributes, "text" | "parts">,
): { part: ClaimCheckPart; label: string | null }[] | null {
  if (!check.parts || check.parts.length === 0) return null;
  const rows = cardRows(check.parts);
  if (rows.length === 0) return null;
  const [only] = rows;
  if (
    rows.length === 1 &&
    only &&
    only.label === null &&
    only.part.verdict !== null &&
    only.part.span.start === 0 &&
    only.part.span.end >= check.text.length
  ) {
    return null;
  }
  return rows;
}

/** A part row's verdict message key, shared by `ClaimPartRows.partVerdictText` and the check record. */
export function partVerdictKey(
  part: ClaimCheckPart,
  options: { stale?: boolean; waiting?: boolean } = {},
): MessageKey {
  if (options.stale) return "claim.why.needs-recheck";
  if (part.verdict === null) return part.itself ? "claim.itself" : "claim.opinion";
  if (options.waiting) return "claim.state.notYetCited";
  switch (part.verdict) {
    case "checking":
      return "claim.part.checking";
    case "supported":
      return "claim.state.supported";
    case "contradicted":
      return "claim.why.contradicted";
    case "not-checked":
      return "claim.state.not-checked";
    default: {
      if (isOwnView(part)) return "claim.state.own-view";
      const named = namedReason(part.unsupported);
      if (named) return `claim.why.${named}`;
      return partFoundNothing(part)
        ? "claim.why.notFound"
        : part.unsupported?.kind === "units"
          ? "claim.why.unitsMayDiffer"
          : "claim.why.unsupported";
    }
  }
}

export type PartVerdictWord =
  | "supported"
  | "contradicted"
  | "overstated"
  | "partly-supported"
  | "units-may-differ"
  | "not-found"
  | "unsupported"
  | "own-view"
  | "not-checked"
  | "opinion";

const PART_KEY_WORDS: Partial<Record<MessageKey, PartVerdictWord>> = {
  "claim.state.supported": "supported",
  "claim.why.contradicted": "contradicted",
  "claim.why.overstated": "overstated",
  "claim.why.partly-supported": "partly-supported",
  "claim.why.unitsMayDiffer": "units-may-differ",
  "claim.why.notFound": "not-found",
  "claim.why.unsupported": "unsupported",
  "claim.state.own-view": "own-view",
  "claim.state.not-checked": "not-checked",
  "claim.part.checking": "not-checked",
  "claim.opinion": "opinion",
  "claim.itself": "opinion",
};

/** A part row's verdict word in machine-readable form (`check_mind`), from `partVerdictKey`. */
export function partVerdictWord(part: ClaimCheckPart): PartVerdictWord {
  return PART_KEY_WORDS[partVerdictKey(part)] ?? "unsupported";
}

/**
 * Plain-language reason stored on a head Unsupported or Own view mark for exported check records
 * (`src/core/checkRecord/read.ts`). Mirrors the single-sentence card (`ClaimCheckCard.tsx`,
 * including legacy `covered`/`uncovered` phrases); `hasStoredPassages` counts Passages on the
 * stored mark BEFORE walls hide them so a walled own-view sentence never falsely claims the
 * Documents hold nothing on it.
 */
export function unsupportedReasonText(
  t: Translate,
  language: Language,
  unsupported: UnsupportedReason | null | undefined,
  ownView: boolean,
  hasStoredPassages: boolean,
): string | null {
  if (ownView) {
    const text = unsupported?.reason?.trim();
    if (text) return text;
    return hasStoredPassages ? null : t("claim.ownView.nothing");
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

/**
 * Why a single part row was marked, in the card's exact words (`ClaimPartRows.partReason`).
 * Never borrows a reason or working from another part. Matches the live card byte-for-byte on
 * every stored shape when `scopeFallback` is given; when omitted (in exported records), returns
 * only the stored reason without a live scope line.
 */
export function partReasonText(
  t: Translate,
  language: Language,
  part: ClaimCheckPart,
  scopeFallback?: { lookedIn: string; read?: { pages: number; of: number } },
): string | null {
  if (part.verdict === null) return t(part.itself ? "claim.itself" : "claim.opinion");
  if (part.verdict === "checking") return t("claim.part.checking");
  if (part.verdict === "not-checked")
    return part.reason ? reasonText(t, language, part.reason, part.detail) : null;
  if (part.verdict === "contradicted") return part.says;
  if (part.verdict !== "unsupported") return null;
  if (isOwnView(part)) {
    return (
      part.unsupported?.reason ||
      (partQuotes(part).length === 0 ? t("claim.ownView.nothing") : null)
    );
  }
  if (part.unsupported?.kind === "forecast-certainty") return t("claim.forecast");
  if (part.unsupported?.kind === "unbacked-cause") return t("claim.unbackedCause");
  if (part.unsupported?.kind === "units" && part.unsupported.units) {
    return t(
      part.unsupported.units === "another"
        ? "claim.unsupported.unitsDiffer"
        : "claim.unsupported.unitsNotGiven",
    );
  }
  if (part.unsupported?.kind === "sign") return t("claim.unsupported.signDiffers");
  if (part.unsupported?.unconfirmed) {
    return [t("claim.unsupported.notConfirmed"), part.unsupported.reason]
      .filter(Boolean)
      .join(language === "zh-CN" ? "" : " ");
  }
  if (part.unsupported?.reason) return part.unsupported.reason;
  if (!scopeFallback) return null;
  // Live card fallbacks when no stored reason was kept (#770, #1608).
  if (part.evidence.length > 0) return t("claim.unsupported.differs");
  if (part.unsupported?.found) return t("claim.unsupported.noReason");
  const { lookedIn, read } = scopeFallback;
  if (read) {
    return t(
      read.pages === read.of
        ? "claim.readAll.notFound"
        : read.of === 1
          ? "claim.readSome.notFound.one"
          : "claim.readSome.notFound",
      { scope: lookedIn, pages: read.pages, of: read.of },
    );
  }
  return t("claim.unsupported.notFound", { scope: lookedIn });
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
