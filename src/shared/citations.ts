/**
 * How a Citation shows: its badge state and the words for it. Pure, shared by
 * the editor and the tests.
 *
 * The badge says whether the quote was found on the cited page, never that the
 * sentence is verified: "found" means the quote is there, not that it supports
 * the claim.
 */
import type {
  CitationAttributes,
  CitationCheck,
  CitationCheckReason,
  CitationLocation,
  CitationRecheck,
  CitationToRecheck,
  Document,
  KeptCitationText,
  QuotedPiece,
  QuotedWords,
  QuotedWordsCheck,
  RecheckResult,
  TranscriptSpeakers,
} from "../core/api";
import type { Language } from "../core/language";
import { formatDate, formatShortDate } from "./dates";
import { displayName } from "./documentNames";
import type { MessageKey } from "./i18n";
import {
  citationLocation,
  englishPrintedLocation,
  formatLocation,
  isTranscriptLocation,
  locationForDocument,
  parseLocation,
  readsIn,
  resolveTimeLocation,
  type Translate,
  withoutPageSection,
} from "./locations";
import { findQuote } from "./quoteMatch";
import { citationReference } from "./sectionLabels";

export { citationReference };

const CITATION_CHECKS: readonly CitationCheck[] = [
  "checking",
  "found",
  "not-found",
  "cant-check",
  "not-checked",
  "unsupported",
  "contradicted",
];

/** A Citation's attributes as a node holds them; what is missing or isn't the right type is left out. */
export function citationAttributesOf(node: Record<string, unknown>): Partial<CitationAttributes> {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const count = (value: unknown) => (typeof value === "number" ? value : null);
  const check = CITATION_CHECKS.find((each) => each === node.check);
  const verdict = text(node.verdict);
  const verdictDocuments = Array.isArray(node.verdictDocuments)
    ? node.verdictDocuments.filter((id): id is string => typeof id === "string" && id !== "")
    : null;
  const yourNoteAt = text(node.yourNoteAt);
  const unsure = Array.isArray(node.unsure)
    ? node.unsure.filter((word): word is string => typeof word === "string")
    : null;
  return {
    passageId: text(node.passageId),
    documentId: text(node.documentId),
    documentName: text(node.documentName),
    contentHash: text(node.contentHash),
    ...(yourNoteAt !== null && { yourNoteAt }),
    pageFrom: count(node.pageFrom),
    pageTo: count(node.pageTo),
    location: citationLocation({
      pageFrom: count(node.pageFrom),
      pageTo: count(node.pageTo),
      location: node.location,
    }),
    quote: text(node.quote),
    ...(check && { check }),
    ...(node.pageChecked === true && { pageChecked: true }),
    ...(unsure && unsure.length > 0 && { unsure }),
    ...(verdict !== null && { verdict }),
    ...(verdictDocuments && verdictDocuments.length > 0 && { verdictDocuments }),
    ...(node.foundByCheck === true && { foundByCheck: true }),
  };
}

export interface CitationState {
  /** What the badge shows. */
  check: CitationCheck;
  /** Why it wasn't found, or can't be checked. */
  reason: CitationCheckReason | null;
  /**
   * The walled Folder that keeps its Document inside it, seen from a Note outside: its last result
   * stands, unread again, and the card says so under the Document's name (#1934).
   */
  keptInside?: string | null;
  /**
   * The live Document the Citation opens: its own, or one with the same
   * content added again after it was deleted. Null once the Document has
   * been deleted, or unlinked with its Linked folder.
   */
  documentId: string | null;
  /**
   * The Document changed after the Citation was made: its current version
   * isn't the one quoted. The check still stands for the version quoted,
   * whose text is kept; `recheckCitation` checks the current one, so the
   * card can say "the Document changed after this was cited" and offer it,
   * as `changedSinceCited` decides: a Transcript that only grew hasn't.
   */
  changedAfterCited: boolean;
  /** The User compared the quote with the page and it matched (#535). */
  pageChecked?: true;
}

/**
 * Whether opening a Citation's page washes its quote: a found one, or a scan's
 * word the reading may have misread, which asks for a look at the page (#535).
 */
export function quoteWashedOnOpen(state: Pick<CitationState, "check" | "reason">): boolean {
  return (
    state.check === "found" ||
    state.check === "unsupported" ||
    state.check === "contradicted" ||
    state.reason === "unsure-word"
  );
}

/**
 * Whether the stored text a Citation's check read is kept, though its
 * Document was unlinked with its Linked folder: every Unit it cites, of the
 * version it quotes (or of any version, if it doesn't say). The viewer asks
 * too, to say why it can't show the Document.
 */
export function citedTextKept(
  attributes: Partial<
    Pick<CitationAttributes, "documentId" | "contentHash" | "pageFrom" | "pageTo">
  >,
  kept: readonly KeptCitationText[],
): boolean {
  const { documentId, contentHash, pageFrom, pageTo } = attributes;
  if (!documentId) return false;
  return kept.some((text) => {
    if (text.documentId !== documentId) return false;
    if (contentHash && text.contentHash !== contentHash) return false;
    // A whole TXT or Markdown file cited before Units: its one text.
    if (typeof pageFrom !== "number") return text.units.length > 0;
    const other = typeof pageTo === "number" ? pageTo : pageFrom;
    const [from, to] = [Math.min(pageFrom, other), Math.max(pageFrom, other)];
    // Units are numbered without gaps, and each is kept once.
    return text.units.filter((unit) => unit >= from && unit <= to).length === to - from + 1;
  });
}

/** What a Citation needs of a live Document: whether it is there, its name, and a web page's address. */
export type LiveDocument = Pick<Document, "id" | "contentHash"> &
  Partial<Pick<Document, "name" | "title" | "speakers" | "web" | "notCited">>;

/** A list of Documents by ID, and by content: one of each content's copies, the same each time. */
interface DocumentIndex {
  byId: ReadonlyMap<string, LiveDocument>;
  byContent: ReadonlyMap<string, LiveDocument>;
}

/**
 * Each list of Documents indexed once, by the list: a Mind looks up a
 * Document for every Citation it shows, often, and a list is replaced, never
 * changed in place, when the Documents change.
 */
const indexes = new WeakMap<readonly LiveDocument[], DocumentIndex>();

function indexOf(documents: readonly LiveDocument[]): DocumentIndex {
  let index = indexes.get(documents);
  if (!index) {
    const byId = new Map<string, LiveDocument>();
    const byContent = new Map<string, LiveDocument>();
    for (const document of documents) {
      if (!byId.has(document.id)) byId.set(document.id, document);
      // Of identical copies, the one whose id sorts first, whatever order the list came in, so
      // a Citation whose own copy is gone names the same copy each time.
      const held = document.contentHash ? byContent.get(document.contentHash) : undefined;
      if (document.contentHash && (!held || document.id < held.id)) {
        byContent.set(document.contentHash, document);
      }
    }
    index = { byId, byContent };
    indexes.set(documents, index);
  }
  return index;
}

/** The live Document a Citation opens: its own, or one with the same content added again after it was deleted. */
export function liveDocumentOf<T extends LiveDocument>(
  attributes: Partial<Pick<CitationAttributes, "documentId" | "contentHash">>,
  documents: readonly T[],
): T | undefined {
  const { byId, byContent } = indexOf(documents);
  const own = attributes.documentId || null;
  return ((own === null ? undefined : byId.get(own)) ??
    (attributes.contentHash ? byContent.get(attributes.contentHash) : undefined)) as T | undefined;
}

/**
 * The address of the web page a Citation's live Document is (`CitationState.documentId`), else
 * null: its footnote names it, and two pages with the same text at two addresses are two sources.
 * The Note's numbers and every export take it from here, so they key a footnote alike.
 */
export function citedAddress(
  documentId: string | null,
  documents: readonly LiveDocument[] | null,
): string | null {
  if (documentId === null || documents === null) return null;
  return indexOf(documents).byId.get(documentId)?.web?.address ?? null;
}

type Named = Partial<Pick<CitationAttributes, "documentId" | "contentHash" | "documentName">>;

/**
 * The name a Citation shows for its Document: the Document's own name while it is here, so a
 * rename shows in every Citation of it, and the name stored when it was cited only when the
 * Document can't be found. The stored name is never rewritten.
 */
export function shownDocumentName(
  attributes: Named,
  documents: readonly LiveDocument[] | null,
): string | null {
  const live = documents ? liveDocumentOf(attributes, documents) : undefined;
  return live?.name === undefined
    ? (attributes.documentName ?? null)
    : displayName({ name: live.name, title: live.title });
}

/** The attributes with `shownDocumentName` for the name: the same object when it is the stored one. */
export function withShownName<T extends Named>(
  attributes: T,
  documents: readonly LiveDocument[] | null,
): T {
  const name = shownDocumentName(attributes, documents);
  return name === (attributes.documentName ?? null)
    ? attributes
    : { ...attributes, documentName: name };
}

/**
 * Whether the User said a scan's quote matches the page (#535): it is found on their word, though a
 * word of it may have been misread. It stands only for the check it was given for: a later check
 * that isn't that one isn't found by it.
 */
export const pageConfirmed = (cited: Partial<CitationAttributes>): boolean =>
  cited.pageChecked === true && cited.check === "cant-check" && cited.checkReason === "unsure-word";

/**
 * The badge state of a Citation, given the User's live Documents (null while
 * they are loading) and the text kept of Documents unlinked with their Linked
 * folder. The check result stored when the Answer finished stands, unless the
 * Document has been deleted since: then it "can't be checked". A Document
 * unlinked with its folder keeps the text its Citations cite, so their check
 * stands too.
 */
export function citationState(
  attributes: Partial<CitationAttributes>,
  documents: readonly LiveDocument[] | null,
  kept: readonly KeptCitationText[] = [],
  keptInside: string | null = null,
  screens: readonly string[] = [],
): CitationState {
  const confirmed = pageConfirmed(attributes);
  const check = confirmed ? "found" : (attributes.check ?? "checking");
  const reason = confirmed ? null : (attributes.checkReason ?? null);
  const location = citationLocation(attributes);
  if (location?.kind === "screen") {
    // Its check stands while its screen is kept; then nothing is left to check (ADR-0031).
    return screenKept(location.screen, screens)
      ? { check, reason, documentId: null, changedAfterCited: false }
      : {
          check: "cant-check",
          reason: "screen-deleted",
          documentId: null,
          changedAfterCited: false,
        };
  }
  const own = attributes.documentId || null;
  if (documents === null) {
    return {
      check,
      reason,
      documentId: own,
      changedAfterCited: false,
      ...(confirmed && { pageChecked: true as const }),
    };
  }
  const live = liveDocumentOf(attributes, documents);
  const changedAfterCited =
    live !== undefined &&
    typeof attributes.contentHash === "string" &&
    attributes.contentHash !== "" &&
    live.contentHash !== attributes.contentHash;
  if (check === "checking") {
    return { check, reason: null, documentId: live?.id ?? own, changedAfterCited: false };
  }
  if (keptInside) {
    return {
      check,
      reason,
      documentId: live?.id ?? own,
      changedAfterCited: false,
      keptInside,
      ...(confirmed && { pageChecked: true as const }),
    };
  }
  if (!live && citedTextKept(attributes, kept)) {
    return {
      check,
      reason,
      documentId: null,
      changedAfterCited: false,
      ...(confirmed && { pageChecked: true as const }),
    };
  }
  if (!live) {
    if (
      own === null &&
      !attributes.contentHash &&
      (check === "not-found" || check === "cant-check")
    ) {
      return { check, reason, documentId: null, changedAfterCited: false };
    }
    return { check: "cant-check", reason: "document-removed", documentId: null, changedAfterCited };
  }
  return {
    check,
    reason,
    documentId: live.id,
    changedAfterCited,
    ...(confirmed && { pageChecked: true as const }),
  };
}

/** Where a Citation's quote stands in its Document's current version. */
export type QuoteStanding = "found" | "moved" | "gone";

/**
 * How a Citation's quote stands in the version `recheck` read: at the
 * Location it cites, at another one, or no longer there. Null while the
 * version isn't checked, and when it can't be checked.
 */
export function quoteStanding(
  cited: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location">>,
  recheck: CitationRecheck | null,
): QuoteStanding | null {
  if (recheck === null || recheck.check === "cant-check") return null;
  if (recheck.check !== "found") return "gone";
  const from = cited.pageFrom ?? null;
  const to = cited.pageTo ?? from;
  const now = recheck.pageFrom;
  if (now !== from || (recheck.pageTo ?? now) !== to) return "moved";
  // The same Units, but a sheet's rows or a Word section's paragraphs can narrow to
  // another place inside them, which the Citation's own label names.
  if (cited.location && recheck.location) {
    return englishPrintedLocation(withoutPageSection(cited.location)) ===
      englishPrintedLocation(withoutPageSection(recheck.location))
      ? "found"
      : "moved";
  }
  return "found";
}

/**
 * Whether a re-check found the quote isn't at its cited Units of the version it read: only then is
 * where it stands in that version looked for (`CitationRecheck.elsewhere`, #3041).
 */
export function quoteNotAtItsPlace(
  recheck: RecheckResult | "failed" | null,
): recheck is CitationRecheck & { contentHash: string } {
  return (
    recheck !== null &&
    recheck !== "failed" &&
    !("keptInside" in recheck) &&
    recheck.check === "not-found" &&
    recheck.checkReason === "quote-not-on-pages" &&
    recheck.contentHash !== null
  );
}

/**
 * Where a Citation's quote stands in the version `recheck` read, as the card and the viewer say
 * it (#3041): at its cited place; "moved" to another, with its Location (null when none names it);
 * or "gone" from that version, only once a look through it (`elsewhere`) found it nowhere. Null
 * while that is unknown: not checked, can't be checked, or not at its cited Units with no look
 * answered. A quote found away from its cited Units stays not found at its place: Needs re-check
 * and every action read `quoteStanding`.
 */
export function whereQuoteStands(
  cited: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location">>,
  recheck: CitationRecheck | null,
): { standing: QuoteStanding; location: CitationLocation | null } | null {
  if (recheck === null) return null;
  // The re-check gives this reason only to a quote it found: the place it carries is the quote's.
  const read: CitationRecheck =
    recheck.checkReason === "quoted-words-not-on-pages"
      ? { ...recheck, check: "found", checkReason: null }
      : recheck;
  const standing = quoteStanding(cited, read);
  if (standing === null) return null;
  if (standing === "moved") return { standing, location: read.location };
  if (standing === "found") return { standing, location: null };
  if (recheck.elsewhere === undefined) return null;
  return recheck.elsewhere === null
    ? { standing: "gone", location: null }
    : { standing: "moved", location: recheck.elsewhere.location };
}

/**
 * When a Document's current version was made: a web page's fetch of that
 * version, else its file's last change, else when it was indexed.
 */
export function versionMoment(
  document: Pick<Document, "modifiedAt" | "updatedAt" | "contentHash"> & {
    web: {
      fetchedAt: string;
      versions: readonly { contentHash: string; fetchedAt: string }[];
    } | null;
  },
): string | null {
  const web = document.web;
  const fetched =
    web?.versions.find((each) => each.contentHash === document.contentHash)?.fetchedAt ??
    web?.fetchedAt;
  return fetched ?? document.modifiedAt ?? document.updatedAt;
}

/**
 * The day a saved web page was fetched again, for the notice that says what the viewer shows
 * instead of the page cited; null for any other Document.
 */
export function fetchedAgainOn(
  document: Parameters<typeof versionMoment>[0] | undefined,
  language: Language,
): string | null {
  if (!document?.web) return null;
  const moment = versionMoment(document);
  return moment ? formatDate(moment, language) : null;
}

/**
 * "This Document changed on 12 October 2026" in a language: when the version
 * the Citation now opens was made. Null while the Document is unchanged.
 */
export function changedOnMessage(
  changed: boolean,
  moment: string | null,
  language: Language,
  t: Translate,
): string | null {
  return changed && moment
    ? t("citation.changed.on", { date: formatDate(moment, language) })
    : null;
}

/**
 * What a Citation's card and the viewer say once its Document changed after it was cited, and, for
 * a file, the line that says on what day: a saved web page's notice has its day in it already.
 */
export function changedSourceLines(
  changedAfterCited: boolean,
  cited: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location">>,
  recheck: RecheckResult | "failed" | null,
  document: Parameters<typeof versionMoment>[0] | undefined,
  language: Language,
  t: Translate,
): { note: ChangedSource | null; on: string | null } {
  // Kept inside a wall the Note is outside: nothing of the new version was read, so nothing is said.
  if (recheck !== null && recheck !== "failed" && "keptInside" in recheck) {
    return { note: null, on: null };
  }
  const note = changedSourceNote(
    changedAfterCited,
    cited,
    recheck,
    t,
    fetchedAgainOn(document, language),
  );
  const on = document?.web
    ? null
    : changedOnMessage(
        changedSinceCited(changedAfterCited, cited, recheck),
        document ? versionMoment(document) : null,
        language,
        t,
      );
  return { note, on };
}

/**
 * Whether a Citation says its Document changed after it was cited, given that its version did
 * (`changedAfterCited`) and the current version as `recheck` read it. A Transcript's version
 * changes with every line a meeting records, so one only grown since (`CitationRecheck.grew`)
 * hasn't changed for it, and nothing is said until the current version is read (#3762). A line
 * edited, split or given another speaker is a change, as any other Document's new version is.
 */
export function changedSinceCited(
  changedAfterCited: boolean,
  cited: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location">>,
  recheck: RecheckResult | "failed" | null,
): boolean {
  if (!changedAfterCited) return false;
  if (!isTranscriptLocation(citationLocation(cited))) return true;
  if (recheck === null) return false;
  return recheck === "failed" || "keptInside" in recheck || recheck.grew !== true;
}

/** What a Citation's card and the viewer say once its Document changed after it was cited. */
export interface ChangedSource {
  notice: string;
  /** How the quote stands in the new version; null while that is looked for, and when it can't be. */
  quote: string | null;
}

/**
 * What a Citation's card and its viewer say when its Document changed after
 * it was cited: that it changed, and where its quote stands in the new
 * version once it is looked for. Null while the Document is as cited (`changedSinceCited`).
 */
export function changedSourceNote(
  changed: boolean,
  cited: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location">>,
  recheck: RecheckResult | "failed" | null,
  t: Translate,
  fetchedAgain: string | null = null,
): ChangedSource | null {
  if (!changedSinceCited(changed, cited, recheck)) return null;
  // A saved page was fetched again: the viewer shows the new copy, and the one cited is kept.
  const notice =
    fetchedAgain === null
      ? t("citation.changedAfterCited")
      : t("citation.changedAfterCited.web", { date: fetchedAgain });
  if (recheck === "failed" || recheck === null) return { notice, quote: null };
  if ("keptInside" in recheck) return null;
  const stands = whereQuoteStands(cited, recheck);
  if (stands === null) return { notice, quote: null };
  if (stands.standing === "found") return { notice, quote: t("citation.changed.still") };
  if (stands.standing === "gone") return { notice, quote: t("citation.changed.gone") };
  const where = stands.location ? formatLocation(stands.location, t) : null;
  return {
    notice,
    quote: where
      ? t("citation.changed.moved", { location: where })
      : t("citation.changed.moved.anywhere"),
  };
}

/**
 * Whether a Citation needs re-check (#99; ADR-0017's amendment): its Document changed after it
 * was cited, and its quote isn't at its place in the current version, as `recheck` found it
 * ("failed" when it couldn't be looked for), unless the User chose to keep citing the old
 * version over that one. Quiet until the current version is looked at.
 */
export function needsRecheck(
  state: Pick<CitationState, "changedAfterCited">,
  attributes: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location" | "keptOver">>,
  recheck: RecheckResult | "failed" | null,
): boolean {
  if (!state.changedAfterCited || recheck === null) return false;
  if (recheck === "failed") return true;
  if ("keptInside" in recheck) return false;
  if (attributes.keptOver && attributes.keptOver === recheck.contentHash) return false;
  return quoteStanding(attributes, recheck) !== "found";
}

/**
 * What Update the sentence… makes a Citation (#99): the words now at its place in its Document's
 * current version when they changed, or its quote where it is now when it moved, checked there.
 * Null when the current version holds nothing to cite in its place. `onPage`: the core's verdict
 * on the words the sentence quoted at that place (`quotedWordsOnPage`).
 */
export function newVersionCitation(
  attributes: Partial<
    Pick<
      CitationAttributes,
      "documentId" | "pageFrom" | "pageTo" | "location" | "quote" | "quotedWords"
    >
  >,
  recheck: RecheckResult | "failed" | null,
  onPage?: QuotedWordsOnPage,
): Partial<CitationAttributes> | null {
  if (recheck === null || recheck === "failed" || "keptInside" in recheck) return null;
  if (recheck.contentHash === null) return null;
  const now =
    recheck.changed?.now ??
    (quoteStanding(attributes, recheck) === "moved"
      ? { ...recheck, quote: attributes.quote ?? "" }
      : null);
  if (!now || now.contentHash === null) return null;
  // The sentence keeps the words it quoted whether the quote moved or its words changed, and a
  // rewrite to the changed words can fail or be refused: words not found stay not found unless the
  // quote cited now has them (#2612). Their closest words were the old version's.
  const asked = parseQuotedWords(attributes.quotedWords);
  const notFound =
    asked &&
    now.check === "found" &&
    !quotedWordsAt(asked, { ...now, documentId: attributes.documentId ?? null }, onPage)
      ? { answer: asked.answer, closest: null }
      : null;
  return {
    passageId: now.passageId,
    contentHash: now.contentHash,
    pageFrom: now.pageFrom,
    pageTo: now.pageTo,
    location: now.location,
    quote: now.quote,
    check: notFound ? "not-found" : now.check,
    checkReason: notFound ? "quoted-words-not-on-pages" : now.checkReason,
    // The version it moves to has the date of that version of the User's note (#335).
    ...(now.yourNoteAt && { yourNoteAt: now.yourNoteAt }),
    // The confirmation was for the quote and page the User looked at, and those changed.
    pageChecked: null,
    unsure: now.unsure ?? null,
    quotedWords: notFound,
    verdict: null,
    verdictDocuments: null,
    keptOver: null,
  };
}

/**
 * Whether the recorded frame supporting a Citation is still in memory.
 */
export const screenKept = (screen: string, screens: readonly string[]): boolean =>
  screens.includes(screen);

/**
 * A Citation's short Location label in a language ("p. 3", "slide 4",
 * "Revenue, rows 12–14", "§ 2.1 Sensitivity", "lines 120–134"); null for a
 * whole TXT or Markdown file cited before Locations.
 */
export function citedLocationFor(
  attributes: Partial<CitationAttributes>,
  documents: readonly LiveDocument[] | null = null,
): CitationLocation | null {
  return locationForDocument(
    citationLocation(attributes),
    shownDocumentName(attributes, documents),
  );
}

export function citedLocation(
  attributes: Partial<CitationAttributes>,
  t: Translate,
  documents: readonly LiveDocument[] | null = null,
): string | null {
  const location = citationLocation(attributes);
  return location
    ? formatLocation(location, t, {
        speakers: citedSpeakers(attributes, documents),
        ...(typeof attributes.quote === "string" && { quote: attributes.quote }),
      })
    : null;
}

/**
 * Like `citedLocation`, but leaves out a section or sheet whose name matches the Document's own
 * name so surfaces that print the Document name beside it never repeat `"Name, § Name"` (#1381).
 */
export function citedLocationWithoutName(
  attributes: Partial<CitationAttributes>,
  t: Translate,
  documents: readonly LiveDocument[] | null = null,
): string | null {
  const location = citedLocationFor(attributes, documents);
  return location
    ? formatLocation(location, t, {
        speakers: citedSpeakers(attributes, documents),
        ...(typeof attributes.quote === "string" && { quote: attributes.quote }),
      })
    : null;
}

/**
 * Who's who in the Transcript a Citation quotes (#138), so its Speaker shows as the User named
 * them now: the Citation stores only its line's label, never a name. Null for any other Document.
 */
export function citedSpeakers(
  attributes: Partial<Pick<CitationAttributes, "documentId" | "contentHash">> & {
    location?: unknown;
  },
  documents: readonly LiveDocument[] | null,
): TranscriptSpeakers | null {
  // A Note keeps its Citations' Locations as JSON text, as the editor stores an attribute.
  if (!documents || parseLocation(attributes.location)?.kind !== "time") return null;
  return liveDocumentOf(attributes, documents)?.speakers ?? null;
}

/**
 * What a Citation calls its Document: "Your note: Field visit, 12 Oct" for a
 * snapshot of a Mind (#335), dated by the version it quotes, else the
 * Document's name.
 */
export function citedName(
  attributes: Partial<Pick<CitationAttributes, "documentName" | "yourNoteAt">>,
  t: Translate,
  language: Language,
): string {
  const name = attributes.documentName ?? "";
  return attributes.yourNoteAt
    ? t("citation.yourNote", {
        title: name,
        date: formatShortDate(attributes.yourNoteAt, language),
      })
    : name;
}

/**
 * Where a Citation points, as "Document, Location". A sheet that shares its
 * Document's name is left out of the Location, so the name isn't said twice.
 * With `language`, a snapshot of a Mind is called "Your note: …" (#335).
 */
export function citationSource(
  attributes: Partial<CitationAttributes>,
  t: Translate,
  language?: Language,
  documents: readonly LiveDocument[] | null = null,
): { name: string; where: string | null; text: string } {
  const name = language ? citedName(attributes, t, language) : (attributes.documentName ?? "");
  const location = citationLocation(attributes);
  if (!location) return { name, where: null, text: name };
  if (location.kind === "screen") {
    const where = formatLocation(location, t, { language });
    return { name: where, where, text: where };
  }
  const shown = locationForDocument(location, name);
  if (!shown) return { name, where: null, text: name };
  const where = formatLocation(shown, t, {
    speakers: citedSpeakers(attributes, documents),
    ...(typeof attributes.quote === "string" && { quote: attributes.quote }),
  });
  return { name, where, text: t("citation.where", { document: name, location: where }) };
}

/** What a Citation's footnote is about: the Document and version quoted, the place, and its check. */
export interface FootnoteSubject {
  documentId: string | null;
  documentName?: string | null;
  contentHash: string | null;
  location: CitationLocation | null;
  /** The note carries the "[unverified]" marker: a verified Citation can't share it. */
  unverified: boolean;
  /** A web page's address, which its footnote names. */
  link?: string | null;
}

/**
 * What makes two Citations one footnote in an export (#1381, #1552): the same file, byte for byte,
 * at the same place, with the same check. A later Citation with this key repeats the first's
 * footnote number, in a Word file and on screen alike (#2292), so identical copies of one file,
 * two Documents, are one source; its footnote names the copy the Note cites first. A Citation
 * with no content hash is its Document's. The place is its own values, not the words it prints
 * as: two places that read alike are still two places.
 */
export function footnoteSubjectKey(subject: FootnoteSubject): string {
  return [
    subject.contentHash
      ? `content:${subject.contentHash}`
      : subject.documentId
        ? `document:${subject.documentId}`
        : subject.documentName
          ? `name:${subject.documentName}`
          : "document:",
    subject.location ? JSON.stringify(subject.location) : "",
    subject.unverified ? "unverified" : "verified",
    subject.link ?? "",
  ].join("\u0000");
}

/** The live Documents, and the text kept of those unlinked with their folder, to settle a check. */
export interface CitationLive {
  documents: readonly LiveDocument[] | null;
  kept?: readonly KeptCitationText[];
}

/**
 * A Citation's footnote subject, its check settled as the live Documents have it: a Document
 * removed since makes a found and a not-found Citation together one unverified footnote (#2292).
 */
export function citationSubject(
  attributes: Partial<CitationAttributes>,
  { documents, kept = [] }: CitationLive,
): FootnoteSubject {
  const state = citationState(attributes, documents, kept);
  return {
    documentId: attributes.documentId ?? null,
    contentHash: attributes.contentHash ?? null,
    location: resolveTimeLocation(
      citationLocation(attributes),
      citedSpeakers(attributes, documents),
      attributes.quote,
    ),
    unverified: state.check !== "found",
    link: citedAddress(state.documentId, documents),
  };
}

/** How a Citation's place reads in a sentence, and the parameters its message takes. */
function placeOf(
  attributes: Partial<CitationAttributes>,
  t: Translate,
): { where: "document" | "transcript" | "in" | "on"; params: Record<string, string> } {
  const location = citationLocation(attributes);
  if (location === null) {
    return { where: "document", params: { document: attributes.documentName ?? "" } };
  }
  const params = { location: formatLocation(location, t, { speaker: false }) };
  // A Transcript's is labelled so, so its check isn't taken for a page's.
  if (isTranscriptLocation(location)) return { where: "transcript", params };
  return { where: readsIn(location) ? "in" : "on", params };
}

/**
 * Whether a Citation's check gave a result: its quote was found or not, or its sentence came out
 * unsupported or contradicted. Checking, can't check and not checked have no result, so nothing
 * may say the Citation was checked (#2375).
 */
export const citationCheckRan = (check: CitationCheck): boolean =>
  check === "found" || check === "not-found" || check === "unsupported" || check === "contradicted";

/** The message key and parameters of a Citation's badge, its Location worded with `t`. */
export function badgeMessage(
  state: Pick<CitationState, "check" | "reason">,
  attributes: Partial<CitationAttributes>,
  t: Translate,
): { key: MessageKey; params?: Record<string, string> } {
  if (citationLocation(attributes)?.kind === "screen") {
    if (state.reason === "screen-deleted") return { key: "citation.screen.deleted" };
    if (state.check === "found") return { key: "citation.badge.found.screen" };
    if (state.check === "not-found") return { key: "citation.badge.notFound.screen" };
  }
  const { where, params } = placeOf(attributes, t);
  switch (state.check) {
    case "checking":
      return { key: "citation.badge.checking" };
    case "found":
      return { key: `citation.badge.found.${where}`, params };
    case "not-found":
      return where === "document" && !params.document
        ? { key: "citation.badge.notFound.unknown" }
        : { key: `citation.badge.notFound.${where}`, params };
    case "cant-check":
      // Words a scan may have misread: the User looks at the page (#535).
      return {
        key:
          state.reason === "unsure-word"
            ? "citation.badge.checkPage"
            : state.reason === "picture"
              ? "citation.badge.pictureNotChecked"
              : "citation.badge.cantCheck",
      };
    case "not-checked":
      return { key: "citation.badge.notChecked" };
    case "unsupported":
      return { key: "citation.badge.unsupported" };
    case "contradicted":
      return { key: "citation.badge.contradicted" };
  }
}

/** The label over the Document's words nearest the words an Answer put in quotation marks (#483). */
export function closestWordsMessage(
  attributes: Partial<CitationAttributes>,
  t: Translate,
): { key: MessageKey; params: Record<string, string> } {
  const { where, params } = placeOf(attributes, t);
  return { key: `citation.closest.${where}`, params };
}

const isPieces = (value: unknown): value is QuotedPiece[] =>
  Array.isArray(value) &&
  value.every(
    (piece) =>
      typeof piece === "object" &&
      piece !== null &&
      typeof (piece as QuotedPiece).text === "string" &&
      typeof (piece as QuotedPiece).found === "boolean",
  );

/** The quoted words a Citation stores (#483), checked; null if it has none. */
export function parseQuotedWords(value: unknown): QuotedWords | null {
  if (typeof value === "string") {
    try {
      return parseQuotedWords(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const { answer, closest, documentWording } = value as Record<string, unknown>;
  if (!isPieces(answer) || answer.length === 0) return null;
  return {
    answer,
    closest: isPieces(closest) && closest.length > 0 ? closest : null,
    ...(typeof documentWording === "string" && documentWording !== "" && { documentWording }),
  };
}

/** The page a Citation's quoted words were found running on to (#2504), checked; null if none. */
export function quotedWordsRunOnTo(value: unknown): CitationLocation | null {
  if (typeof value === "string") {
    try {
      return quotedWordsRunOnTo(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  return parseLocation((value as Record<string, unknown>).runsOnTo);
}

/** The words a Citation's Answer quoted that are a cited Document's name (#2504); null if none. */
export function quotedNameOf(value: unknown): string | null {
  if (typeof value === "string") {
    try {
      return quotedNameOf(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const { name } = value as Record<string, unknown>;
  return typeof name === "string" && name.trim() !== "" ? name : null;
}

/** What a Citation stores of the check of its Answer's quoted words, any kind, checked; null if nothing. */
export function parseQuotedWordsCheck(value: unknown): QuotedWordsCheck | null {
  const runsOnTo = quotedWordsRunOnTo(value);
  const name = quotedNameOf(value);
  return parseQuotedWords(value) ?? (runsOnTo && { runsOnTo }) ?? (name !== null ? { name } : null);
}

/**
 * Whether the words the Answer put in quotation marks are in `text` too, as the
 * Citation check looks for them: the pieces joined as the sentence wrote them,
 * not each anywhere on its own. A Citation that asked for none counts as
 * found, so only a Citation with such words can fail this.
 */
export function quotedWordsFoundIn(text: string, value: unknown): boolean {
  const quoted = parseQuotedWords(value);
  if (quoted === null) return true;
  return findQuote(text, quoted.answer.map((piece) => piece.text).join("")) !== null;
}

/** The place a Citation would cite once Update the sentence… or Replace rewrites it. */
export type PlaceToCite = Partial<
  Pick<
    CitationAttributes,
    "documentId" | "contentHash" | "pageFrom" | "pageTo" | "location" | "quote"
  >
>;

/**
 * The core's verdict on a Citation's quoted words at a place (`quotedWordsOnPage`): true or false
 * once it has one, null when it couldn't read the place, undefined until it has answered.
 */
export type QuotedWordsOnPage = (
  words: QuotedWords,
  cited: PlaceToCite,
) => boolean | null | undefined;

/**
 * Whether the words a Citation's sentence quoted that its check didn't find (#483) are at
 * `cited`, as one rule judges them wherever a Citation is checked (#2712): by the core's verdict
 * on the cited page; until it has one, only when they are in the quote it cites there, which the
 * page holds. A Citation that asked for none counts as found.
 */
export function quotedWordsAt(
  value: unknown,
  cited: PlaceToCite,
  onPage?: QuotedWordsOnPage,
): boolean {
  const words = parseQuotedWords(value);
  if (words === null) return true;
  return onPage?.(words, cited) ?? quotedWordsFoundIn(cited.quote ?? "", words);
}

/**
 * The core's verdict on a Citation's quoted words at a place it would cite (#2712): the
 * Citation it would become, checked again with them, so it reads found only where a re-check
 * would find it too. Null when the core couldn't read that place: kept inside a wall, its
 * version's text gone, or a page it can't check.
 */
export async function quotedWordsOnPage(
  recheck: (input: CitationToRecheck) => RecheckResult | Promise<RecheckResult>,
  cited: PlaceToCite,
  words: QuotedWords,
): Promise<boolean | null> {
  const { documentId, quote } = cited;
  if (!documentId || !quote) return null;
  const result = await recheck({
    documentId,
    quote,
    pageFrom: cited.pageFrom ?? null,
    pageTo: cited.pageTo ?? null,
    contentHash: cited.contentHash ?? null,
    location: cited.location ?? null,
    quotedWords: words,
  });
  if ("keptInside" in result || result.contentHash === null) return null;
  const checked =
    cited.contentHash && result.contentHash !== cited.contentHash ? result.inQuotedVersion : result;
  if (!checked || checked.check === "cant-check") return null;
  return checked.check === "found";
}
