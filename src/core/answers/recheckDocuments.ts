import { vaultReadableQuote } from "../../shared/obsidian";
import type { TextRange } from "../../shared/quoteMatch";
import { transcriptCueLines } from "../../shared/units";
import type { CitationLocation, CitationRecheck, Document, TranscriptSpeakers } from "../api";
import type { PageText } from "../documents/passages";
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
  /** Pre-re-read Units kept for cited versions whose reading changed on the same bytes (#576). */
  priorPageTexts?: AnswerDocuments["pageTexts"];
  /** Whether a live Document is a Markdown note inside an Obsidian vault (#576). */
  isVaultNote?(documentId: string): boolean;
  /** A live Document's name as the app shows it, which words in quotation marks may give (#2504). */
  documentName(documentId: string): string | null;
  /** Who's who in a Transcript (#138): who speaks each line now; null for none. */
  speakersOf?(documentId: string): TranscriptSpeakers | null;
  /** Live Documents, for the sheets a workbook hides and doesn't read (#2338). */
  getMany?(documentIds: readonly string[]): readonly Pick<Document, "unreadParts">[];
  /** The live Passages of the current version covering these Units, in reading order. */
  passagesCovering(
    documentId: string,
    from: number | null,
    to: number | null,
  ): { id: string; text: string }[];
}

/** Returns kept prior-reading Units for `(documentId, contentHash)` when present (#576). */
export function priorUnitsOf(
  documents: RecheckDocuments,
  documentId: string,
  contentHash: string,
): PageText[] | null {
  const units = documents.priorPageTexts?.(documentId, contentHash, null, null);
  return units && units.length > 0 ? units : null;
}

/**
 * Whether version `after` of a Transcript holds every line of version `before` as it was, in its
 * order, with only lines added after them, as a meeting's Transcript grows while it records. A line
 * edited, split, dropped, moved or given another speaker is a change; so is any other Document, and
 * a version whose text is no longer kept.
 */
export function onlyGrew(
  documents: RecheckDocuments,
  documentId: string,
  before: string,
  after: string,
): boolean {
  const linesOf = (version: string) => {
    const units = documents.pageTexts(documentId, version, null, null);
    return units.every((unit) => unit.kind === "cues") ? transcriptCueLines(units) : [];
  };
  const was = linesOf(before);
  const now = linesOf(after);
  return (
    was.length > 0 &&
    now.length >= was.length &&
    was.every((line, index) => {
      const kept = now[index];
      return (
        kept !== undefined &&
        kept.startMs === line.startMs &&
        kept.endMs === line.endMs &&
        kept.text === line.text &&
        kept.label === line.label
      );
    })
  );
}

/** Whether `units` are a multi-Unit row span on the one sheet a Citation names (#3961). */
export function isRowsSpan(
  units: readonly PageText[],
  location: CitationLocation | null | undefined,
  maxPages: number,
): boolean {
  return (
    location?.kind === "rows" &&
    units.length > maxPages &&
    units.every((unit) => unit.kind === "rows" && (unit.label?.sheet ?? null) === location.sheet)
  );
}

type NotOnPages =
  | { check: "not-found"; checkReason: "quote-not-on-pages" }
  | { check: "cant-check"; checkReason: "hidden-sheet" };

/**
 * A quote that isn't at its cited Units: not found, unless it cites a sheet the workbook hides
 * and whose hidden sheets aren't read now, where it may still be (#2338). That can't be checked,
 * and keeps its Location, so the next recheck still knows the sheet and reading the hidden
 * sheets again finds the quote.
 */
export function notOnPages(
  documents: RecheckDocuments,
  input: { documentId: string; location?: CitationLocation | null },
  result: (check: NotOnPages) => CitationRecheck,
): CitationRecheck {
  const sheet = input.location?.kind === "rows" ? input.location.sheet : null;
  const [document] = sheet === null ? [] : (documents.getMany?.([input.documentId]) ?? []);
  if (sheet === null || !document?.unreadParts?.hiddenSheets.includes(sheet)) {
    return result({ check: "not-found", checkReason: "quote-not-on-pages" });
  }
  const unread = result({ check: "cant-check", checkReason: "hidden-sheet" });
  return { ...unread, location: input.location ?? null };
}

/** Retries a version check against prior reading Units when the current clean text didn't match (#576). */
export function withPriorFallback<T extends { check: string }>(
  documents: RecheckDocuments,
  documentId: string,
  contentHash: string,
  run: (units?: PageText[]) => T | null,
): { value: T; units?: readonly PageText[] } | null {
  const checked = run();
  if (checked?.check === "found") return { value: checked };
  const prior = priorUnitsOf(documents, documentId, contentHash);
  const retry = prior ? run(prior) : null;
  if (retry?.check === "found") return { value: retry, units: prior ?? undefined };
  return checked ? { value: checked } : null;
}

/** Filters `units` to `[pageFrom, pageTo]`, or returns all when either end is null. */
export function unitsInRange(
  units: readonly PageText[],
  range: { pageFrom: number | null; pageTo: number | null },
): PageText[] {
  return units.filter(
    (unit) =>
      range.pageFrom === null ||
      range.pageTo === null ||
      (unit.page !== null && unit.page >= range.pageFrom && unit.page <= range.pageTo),
  );
}

/** Retries a quote match in the same Unit with its vault-readable text when on a vault note (#576). */
export function matchWithVaultFallback(
  documents: RecheckDocuments,
  documentId: string,
  quote: string,
  match: (q: string) => TextRange[] | null,
  allowVault = true,
): TextRange[] | null {
  const direct = match(quote);
  if (direct || !allowVault || !documents.isVaultNote?.(documentId)) return direct;
  const alt = vaultReadableQuote(quote);
  return alt ? match(alt) : null;
}

/** Retries a selection's `placesIn` lookup in the same Unit with vault-readable text (#576). */
export function placesWithVaultFallback(
  documents: RecheckDocuments,
  documentId: string,
  text: string,
  around: { before?: string; after?: string },
  find: (needle: string, ctx: { before?: string; after?: string }) => TextRange[][],
): { places: TextRange[][]; text: string } {
  const direct = find(text, around);
  if (direct.length > 0 || !documents.isVaultNote?.(documentId)) return { places: direct, text };
  const alt = vaultReadableQuote(text);
  if (!alt) return { places: direct, text };
  const altAround = {
    before: around.before ? (vaultReadableQuote(around.before) ?? around.before) : undefined,
    after: around.after ? (vaultReadableQuote(around.after) ?? around.after) : undefined,
  };
  return { places: find(alt, altAround), text: alt };
}
