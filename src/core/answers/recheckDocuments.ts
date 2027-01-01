import { cleanQuote } from "../../shared/quotedSpans";
import { findQuote } from "../../shared/quoteMatch";
import type { RestatedQuote } from "../../shared/restated";
import type {
  CitationLocation,
  CitationRecheck,
  CitationToRecheck,
  Document,
  TranscriptSpeakers,
} from "../api";
import { quotesHidden } from "../documents/hiddenWords";
import type { AnswerDocuments } from "./citations";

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
