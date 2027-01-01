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
import type { PageText } from "../documents/passages";
import type { AnswerDocuments, PageRange } from "./citations";

export interface SheetCandidate {
  sheet: string;
  ranges: PageRange[];
}

export type SheetSearch = { kind: "as-cited" } | { kind: "sheets"; sheets: SheetCandidate[] };

function rangesOnSheet(
  sheetUnits: readonly PageText[],
  location: Extract<CitationLocation, { kind: "rows" }>,
  cited: PageRange,
): PageRange[] {
  const ranges: PageRange[] = [];
  const seen = new Set<string>();
  const add = (pageFrom: number, pageTo: number) => {
    const key = `${pageFrom}:${pageTo}`;
    if (!seen.has(key)) {
      seen.add(key);
      ranges.push({ pageFrom, pageTo });
    }
  };
  const pages = sheetUnits.flatMap((u) => (u.page === null ? [] : [u.page]));
  const { pageFrom: citedFrom, pageTo: citedTo } = cited;
  if (citedFrom !== null && citedTo !== null) {
    const inCited = pages.filter((p) => p >= citedFrom && p <= citedTo);
    const first = inCited[0];
    const last = inCited.at(-1);
    if (first !== undefined && last !== undefined) add(first, last);
  }
  const overlapping = sheetUnits.flatMap((unit, index) => {
    if (unit.page === null) return [];
    const rows = unit.label?.rows ?? [];
    const body = index === 0 ? rows : rows.slice(repeatedLines(unit.label));
    const first = body[0];
    const last = body.at(-1);
    return first !== undefined &&
      last !== undefined &&
      first <= location.to &&
      last >= location.from
      ? [unit.page]
      : [];
  });
  const firstOverlap = overlapping[0];
  const lastOverlap = overlapping.at(-1);
  if (firstOverlap !== undefined && lastOverlap !== undefined) {
    add(firstOverlap, lastOverlap);
    for (const page of overlapping) add(page, page);
  }
  const solePage = pages[0];
  if (pages.length === 1 && solePage !== undefined) add(solePage, solePage);
  return ranges;
}

/**
 * Decides which workbook sheets (and Unit ranges on each) may hold a row Citation:
 * - if the cited sheet name exists now, only that sheet;
 * - if the cited sheet is hidden, no visible sheet (so `notOnPages` reports `hidden-sheet`);
 * - if the cited sheet name is gone and the cited version's text is kept, only sheets whose names
 *   did not exist in the cited version (a renamed sheet, never an already-named sheet that slid);
 * - if the cited version's text is no longer kept, fall back to the cited Unit as before.
 */
export function sheetSearchFor(
  documents: RecheckDocuments,
  input: Pick<CitationToRecheck, "documentId" | "location" | "pageFrom" | "pageTo"> & {
    contentHash?: string | null;
  },
  currentUnits: readonly PageText[],
): SheetSearch {
  const { location } = input;
  if (
    location?.kind !== "rows" ||
    location.sheet === null ||
    !currentUnits.some((unit) => unit.kind === "rows")
  ) {
    return { kind: "as-cited" };
  }
  const bySheet = new Map<string, PageText[]>();
  for (const unit of currentUnits) {
    const name = unit.kind === "rows" ? (unit.label?.sheet ?? null) : null;
    if (name === null) continue;
    const list = bySheet.get(name);
    if (list) list.push(unit);
    else bySheet.set(name, [unit]);
  }
  const cited: PageRange = { pageFrom: input.pageFrom, pageTo: input.pageTo };
  const sameSheet = bySheet.get(location.sheet);
  if (sameSheet) {
    return {
      kind: "sheets",
      sheets: [{ sheet: location.sheet, ranges: rangesOnSheet(sameSheet, location, cited) }],
    };
  }
  const [doc] = documents.getMany?.([input.documentId]) ?? [];
  if (doc?.unreadParts?.hiddenSheets.includes(location.sheet)) {
    return { kind: "sheets", sheets: [] };
  }
  const citedUnits = input.contentHash
    ? documents.pageTexts(input.documentId, input.contentHash, null, null)
    : [];
  if (citedUnits.length === 0) return { kind: "as-cited" };
  const oldNames = new Set(
    citedUnits.flatMap((unit) =>
      unit.kind === "rows" && unit.label?.sheet ? [unit.label.sheet] : [],
    ),
  );
  const sheets: SheetCandidate[] = [];
  for (const [name, sheetUnits] of bySheet) {
    if (!oldNames.has(name)) {
      sheets.push({ sheet: name, ranges: rangesOnSheet(sheetUnits, location, cited) });
    }
  }
  return { kind: "sheets", sheets };
}

/**
 * Matches a Citation against the current version's Units, applying `sheetSearchFor` when it is a
 * workbook row Citation. If multiple new sheets hold the quote, takes the one at the cited Unit,
 * else returns null so the caller reports `not-found`.
 */
export function matchOnWorkbookSheets(
  documents: RecheckDocuments,
  input: Pick<CitationToRecheck, "documentId" | "location" | "pageFrom" | "pageTo"> & {
    contentHash?: string | null;
  },
  units: readonly PageText[],
  inRange: (range: PageRange) => readonly PageText[],
  matchIn: (
    range: readonly PageText[],
    target: PageRange,
    targetLocation: CitationLocation | null | undefined,
  ) => CitationRecheck | null,
): { matched: CitationRecheck | null; restricted: boolean } {
  const cited: PageRange = { pageFrom: input.pageFrom, pageTo: input.pageTo };
  const search = sheetSearchFor(documents, input, units);
  if (search.kind === "as-cited") {
    return { matched: matchIn(inRange(cited), cited, input.location), restricted: false };
  }
  const matches: CitationRecheck[] = [];
  for (const { sheet, ranges } of search.sheets) {
    const sheetLocation =
      input.location?.kind === "rows" ? { ...input.location, sheet } : input.location;
    for (const candidate of ranges) {
      const sheetRange = inRange(candidate).filter(
        (unit) => unit.kind === "rows" && (unit.label?.sheet ?? null) === sheet,
      );
      const hit = matchIn(sheetRange, candidate, sheetLocation);
      if (hit) {
        matches.push(hit);
        break;
      }
    }
  }
  if (matches.length === 1 && matches[0]) return { matched: matches[0], restricted: true };
  const { pageFrom: citedFrom, pageTo: citedTo } = cited;
  if (matches.length > 1 && citedFrom !== null && citedTo !== null) {
    const atCited = matches.filter(
      (m) =>
        m.pageFrom !== null && m.pageTo !== null && m.pageFrom <= citedTo && m.pageTo >= citedFrom,
    );
    if (atCited.length === 1 && atCited[0]) return { matched: atCited[0], restricted: true };
  }
  return { matched: null, restricted: true };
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

/**
 * Checks a quote at its cited Units, and a Transcript's line that isn't there at its time in
 * whichever block that is now: lines filled in before it, as after a crash in a call, move it to a
 * later block (#5203).
 */
export function recheckAtItsTime<
  Cited extends Pick<CitationToRecheck, "documentId" | "location" | "pageFrom" | "pageTo">,
>(
  documents: RecheckDocuments,
  input: Cited,
  recheck: (documents: RecheckDocuments, input: Cited) => CitationRecheck,
): CitationRecheck {
  const now = recheck(documents, input);
  const { location } = input;
  if (now.check !== "not-found" || now.contentHash === null || location?.kind !== "time") {
    return now;
  }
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
