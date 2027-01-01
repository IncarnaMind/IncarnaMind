import { cleanQuote } from "../../shared/quotedSpans";
import { findQuote } from "../../shared/quoteMatch";
import type { RestatedQuote } from "../../shared/restated";
import { repeatedLines } from "../../shared/units";
import type {
  CitationLocation,
  CitationRecheck,
  CitationToRecheck,
  Document,
  TranscriptSpeakers,
} from "../api";
import { quotesHidden } from "../documents/hiddenWords";
import type { AnswerDocuments } from "./citations";

/**
 * When a Citation names a workbook sheet (`location.kind === "rows"` with a non-null `sheet`),
 * restricts `units` to that sheet so reordering, adding, hiding or resizing earlier sheets never
 * matches the quote on a different sheet.
 */
export function unitsOnCitedSheet<
  U extends { kind?: string; label?: { sheet?: string | null } | null },
>(units: readonly U[], location: CitationLocation | null | undefined): readonly U[] {
  const sheet = location?.kind === "rows" ? location.sheet : null;
  if (sheet === null || !units.some((unit) => unit.kind === "rows")) return units;
  return units.filter((unit) => unit.kind === "rows" && (unit.label?.sheet ?? null) === sheet);
}

/** What re-checking a Citation against the current version needs from Documents. */
export interface RecheckDocuments {
  /** The current version of a live Document; null if it was deleted. */
  currentVersion(documentId: string): string | null;
  /**
   * The day the version's snapshot was taken, when it is the User's own note (#335):
   * `contentHash` is the version quoted, null for the Document's own.
   */
  yourNoteAt?(documentId: string, contentHash: string | null): string | null;
  pageTexts: AnswerDocuments["pageTexts"];
  /** A live Document's name as the app shows it, which words in quotation marks may give (#2504). */
  documentName(documentId: string): string | null;
  /** Who's who in a Transcript (#138): who speaks each line now; null for none. */
  speakersOf?(documentId: string): TranscriptSpeakers | null;
  /** Live Documents, for the sheets a workbook hides and doesn't read (#2338). */
  getMany?(documentIds: readonly string[]): readonly Pick<Document, "unreadParts">[];
  /** The paragraphs of a Word file that hold hidden words, whole; none are read (#5198). */
  hiddenWords?(documentId: string): readonly string[];
  /** Quotes of a version that stand elsewhere, or read otherwise, since it was read again (#5198). */
  restated?(documentId: string, contentHash: string): readonly RestatedQuote[];
  /** The live Passages of the current version covering these Units, in reading order. */
  passagesCovering(
    documentId: string,
    from: number | null,
    to: number | null,
  ): { id: string; text: string }[];
}

type NotOnPages =
  | { check: "not-found"; checkReason: "quote-not-on-pages" }
  | { check: "cant-check"; checkReason: "hidden-sheet" | "hidden-text" };

/**
 * A quote that isn't at its cited Units: not found, unless it cites a sheet the workbook hides
 * and whose hidden sheets aren't read now, where it may still be (#2338). That can't be checked,
 * and keeps its Location, so the next recheck still knows the sheet and reading the hidden
 * sheets again finds the quote. Nor can one of words a Word file hides, if it shows them nowhere else (#5198).
 */
export function notOnPages(
  documents: RecheckDocuments,
  input: { documentId: string; quote: string; location?: CitationLocation | null },
  result: (check: NotOnPages) => CitationRecheck,
): CitationRecheck {
  if (
    quotesHidden(input.quote, documents.hiddenWords?.(input.documentId) ?? []) &&
    !documents
      .pageTexts(input.documentId, documents.currentVersion(input.documentId) ?? "", null, null)
      .some(({ text }) => findQuote(text, cleanQuote(input.quote)))
  ) {
    const hidden = result({ check: "cant-check", checkReason: "hidden-text" });
    return { ...hidden, location: input.location ?? null };
  }
  const sheet = input.location?.kind === "rows" ? input.location.sheet : null;
  const [document] = sheet === null ? [] : (documents.getMany?.([input.documentId]) ?? []);
  if (sheet === null || !document?.unreadParts?.hiddenSheets.includes(sheet)) {
    return result({ check: "not-found", checkReason: "quote-not-on-pages" });
  }
  const unread = result({ check: "cant-check", checkReason: "hidden-sheet" });
  return { ...unread, location: input.location ?? null };
}

const MIN_SHEET_SHIFT_QUOTE = 16;

function recheckOnItsSheet<
  Cited extends Pick<
    CitationToRecheck,
    "documentId" | "location" | "pageFrom" | "pageTo" | "quote"
  >,
>(
  documents: RecheckDocuments,
  input: Cited,
  now: CitationRecheck,
  recheck: (documents: RecheckDocuments, input: Cited) => CitationRecheck,
): CitationRecheck {
  const { location } = input;
  if (now.contentHash === null || location?.kind !== "rows" || location.sheet === null) return now;
  const sheetUnits = documents
    .pageTexts(input.documentId, now.contentHash, null, null)
    .flatMap((unit) =>
      unit.kind === "rows" && (unit.label?.sheet ?? null) === location.sheet && unit.page !== null
        ? [{ unit, page: unit.page }]
        : [],
    )
    .map(({ unit, page }, index) => {
      const rows = unit.label?.rows ?? [];
      const body = index === 0 ? rows : rows.slice(repeatedLines(unit.label));
      return { page, body };
    });
  if (sheetUnits.length === 0) return now;
  const allPages = sheetUnits.map((u) => u.page);
  const overlapping = sheetUnits
    .filter(({ body }) => {
      const first = body[0];
      const last = body.at(-1);
      return (
        first !== undefined && last !== undefined && first <= location.to && last >= location.from
      );
    })
    .map((u) => u.page);
  const span =
    input.pageFrom !== null && input.pageTo !== null && input.pageTo >= input.pageFrom
      ? input.pageTo - input.pageFrom + 1
      : 1;
  const candidates: [number, number][] = [];
  const seen = new Set<string>();
  const add = (from: number, to: number) => {
    const key = `${from}:${to}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push([from, to]);
    }
  };
  const firstOverlap = overlapping[0];
  const lastOverlap = overlapping.at(-1);
  if (firstOverlap !== undefined && lastOverlap !== undefined) {
    add(firstOverlap, lastOverlap);
    for (const page of overlapping) add(page, page);
  }
  const solePage = allPages[0];
  if (allPages.length === 1 && solePage !== undefined) {
    add(solePage, solePage);
  } else if (span > 1 && firstOverlap !== undefined) {
    const firstIdx = allPages.indexOf(firstOverlap);
    const endPage = allPages[firstIdx + span - 1];
    if (firstIdx >= 0 && endPage !== undefined) add(firstOverlap, endPage);
  }
  // If rows were inserted or removed earlier on a multi-unit sheet, check its other units (nearest
  // first) only for a row/multi-cell or long quote, so a short edited figure cannot jump copies.
  const cleaned = cleanQuote(input.quote);
  if (allPages.length > 1 && (cleaned.includes("\t") || cleaned.length >= MIN_SHEET_SHIFT_QUOTE)) {
    const dist = ({ body }: (typeof sheetUnits)[number]) => {
      const first = body[0];
      const last = body.at(-1);
      return first === undefined || last === undefined
        ? Number.POSITIVE_INFINITY
        : Math.abs((first + last) / 2 - location.from);
    };
    for (const u of [...sheetUnits].sort((a, b) => dist(a) - dist(b))) add(u.page, u.page);
    for (let i = 1; i < allPages.length; i++) {
      const prev = allPages[i - 1];
      const curr = allPages[i];
      if (prev !== undefined && curr !== undefined) add(prev, curr);
    }
  }
  for (const [pageFrom, pageTo] of candidates) {
    const there = recheck(documents, { ...input, pageFrom, pageTo });
    if (there.check === "found" || there.checkReason === "unsure-word") return there;
  }
  return now;
}

/**
 * Checks a quote at its cited Units, and when not found there:
 * - for a Transcript (`time`), checks whichever block holds that time now (#5203);
 * - for a workbook (`rows` with a named sheet), checks that same sheet's current Units so
 *   reordering sheets or resizing earlier sheets keeps Citations on their sheet without ever
 *   matching on another sheet.
 */
export function recheckAtItsTime<
  Cited extends Pick<
    CitationToRecheck,
    "documentId" | "location" | "pageFrom" | "pageTo" | "quote"
  >,
>(
  documents: RecheckDocuments,
  input: Cited,
  recheck: (documents: RecheckDocuments, input: Cited) => CitationRecheck,
): CitationRecheck {
  const now = recheck(documents, input);
  const { location } = input;
  if (now.check !== "not-found" || now.contentHash === null) return now;
  if (location?.kind === "rows" && location.sheet !== null) {
    return recheckOnItsSheet(documents, input, now, recheck);
  }
  if (location?.kind !== "time") return now;
  const pages = documents
    .pageTexts(input.documentId, now.contentHash, null, null)
    .filter(
      ({ kind, label }) =>
        kind === "cues" && Number(label?.from) <= location.to && Number(label?.to) >= location.from,
    )
    .flatMap(({ page }) => (page === null ? [] : [page]));
  for (const [pageFrom, pageTo] of [
    ...pages.map((page) => [page, page] as const),
    ...pages.slice(1).map((page) => [page - 1, page] as const),
  ]) {
    const there = recheck(documents, { ...input, pageFrom, pageTo });
    if (there.check === "found") return there;
  }
  return now;
}
