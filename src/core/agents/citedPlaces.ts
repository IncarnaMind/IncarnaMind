import { parseLocation } from "../../shared/locations";
import type { Citation, CitationRecheck } from "../api";
import type { CitedPlace } from "../citedPages";
import type { AgentCitation } from "./citations";
import { extractCitationTokens } from "./inlineCitations";
import type { CitedToken } from "./proposals";

const unitNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;

/** Extracts a `CitedPlace` from raw Citation node attributes so `citedPages.citationsMade` can queue its page image. */
export function citedPlaceOf(attributes: Readonly<Record<string, unknown>>): CitedPlace | null {
  const documentId = typeof attributes.documentId === "string" ? attributes.documentId : "";
  const contentHash = typeof attributes.contentHash === "string" ? attributes.contentHash : "";
  if (!documentId || !contentHash) return null;
  return {
    documentId,
    contentHash,
    pageFrom: unitNumber(attributes.pageFrom),
    pageTo: unitNumber(attributes.pageTo),
    location: parseLocation(attributes.location),
  };
}

/** Records `CitedPlace` entries from resolved `tokensIn` entries that landed in a Note. */
export function recordLandedCitations(
  tokens: ReadonlyMap<string, { cited: CitedToken | null }>,
  citationsMade: ((citations: readonly CitedPlace[]) => void) | undefined,
  onError?: (error: unknown) => void,
): void {
  if (!citationsMade) return;
  const places: CitedPlace[] = [];
  for (const entry of tokens.values()) {
    if (!entry.cited) continue;
    const place = citedPlaceOf(entry.cited.attributes);
    if (place) places.push(place);
  }
  if (places.length === 0) return;
  try {
    citationsMade(places);
  } catch (error) {
    if (onError) onError(error);
    else throw error;
  }
}

/** Records emitted and pre-minted Citations in a persisted own-AI reply (#4256). */
export function recordReplyCitations(
  emitted: readonly CitedPlace[],
  rewritten: string,
  pairingId: string,
  getKept: (pairingId: string, token: string) => AgentCitation | null,
  citationsMade: ((citations: readonly CitedPlace[]) => void) | undefined,
  onError?: (error: unknown) => void,
): void {
  if (!citationsMade) return;
  const all: CitedPlace[] = [...emitted];
  for (const tok of extractCitationTokens(rewritten)) {
    if (!/^[a-z0-9]{8}$/.test(tok)) continue;
    const kept = getKept(pairingId, tok);
    if (kept) all.push(kept);
  }
  if (all.length === 0) return;
  try {
    citationsMade(all);
  } catch (error) {
    if (onError) onError(error);
    else throw error;
  }
}

/** A minted Citation as its Document holds it now; null unless its quote is found there. */
export function foundCitationNow(kept: AgentCitation, now: CitationRecheck): Citation | null {
  if (now.check !== "found" || now.contentHash === null) return null;
  return {
    passageId: now.passageId ?? kept.passageId,
    documentId: kept.documentId,
    documentName: kept.documentName,
    contentHash: now.contentHash,
    pageFrom: now.pageFrom,
    pageTo: now.pageTo,
    location: now.location ?? kept.location,
    quote: kept.quote,
    ...(now.yourNoteAt && { yourNoteAt: now.yourNoteAt }),
    check: "found",
    checkReason: null,
  };
}

/**
 * A minted Citation whose quote sits on a scan's unsure word or no-text page now; kept separate
 * from `foundCitationNow` so callers never mistake `cant-check` for `found` (#4346).
 */
export function cantCheckCitationNow(
  kept: AgentCitation,
  now: CitationRecheck,
  documentName = kept.documentName,
): Citation | null {
  if (now.check !== "cant-check" || now.contentHash === null) return null;
  if (
    now.checkReason !== "unsure-word" &&
    now.checkReason !== "no-text" &&
    now.checkReason !== "picture"
  ) {
    return null;
  }
  return {
    passageId: now.passageId ?? kept.passageId,
    documentId: kept.documentId,
    documentName,
    contentHash: now.contentHash,
    pageFrom: now.pageFrom,
    pageTo: now.pageTo,
    location: now.location ?? kept.location,
    quote: kept.quote,
    ...(now.yourNoteAt && { yourNoteAt: now.yourNoteAt }),
    check: "cant-check",
    checkReason: now.checkReason,
    ...(now.unsure && now.unsure.length > 0 && { unsure: [...now.unsure] }),
  };
}

export function unverifiedReplyCitation(
  check: "not-found" | "cant-check",
  quote: string,
  documentId = "",
  documentName = "",
): Citation {
  return {
    passageId: "",
    documentId,
    documentName,
    contentHash: "",
    pageFrom: null,
    pageTo: null,
    location: null,
    quote,
    check,
    checkReason: null,
  };
}

export const isLocatedCitation = (citation: Citation | null | undefined): citation is Citation =>
  citation != null &&
  (citation.check === "found" ||
    (citation.check === "cant-check" && citation.checkReason === "unsure-word"));

/** The quote a window is centred on: an unsure-word quote already inside the first window keeps the start. */
export const windowQuoteOf = (
  text: string,
  citation: Citation | null,
  limit: number,
): string | null => {
  if (!citation) return null;
  if (citation.check === "found") return citation.quote;
  const at = text.indexOf(citation.quote);
  return at >= 0 && at + citation.quote.length <= limit ? null : citation.quote;
};

/** Scan places on `cant-check` check results whose page images should be queued (`citationsMade`, #4346). */
export const cantCheckScanPlaces = (
  judged: readonly {
    cantCheckCites?: {
      readonly unsureQuotes?: readonly Citation[];
      readonly noTextQuotes?: readonly Citation[];
    };
  }[],
): Citation[] =>
  judged.flatMap((each) => [
    ...(each.cantCheckCites?.unsureQuotes ?? []),
    ...(each.cantCheckCites?.noTextQuotes ?? []),
  ]);

/** Resolves stored Citation attributes for a checked `[cite:…]` token, keeping `cant-check` on current scans (#4346). */
export function checkedTokenAttributes(
  kept: KeptCitation,
  now: RecheckedCitation,
  found: Citation | null,
  documentName: string,
  changed: boolean,
  check: Citation["check"],
): Record<string, unknown> {
  if (found) return { ...found };
  const cantCheck = cantCheckCitationNow(kept, now, documentName);
  if (cantCheck) return { ...cantCheck };
  const asMinted = {
    passageId: kept.passageId,
    documentId: kept.documentId,
    documentName: kept.documentName,
    contentHash: kept.contentHash,
    pageFrom: kept.pageFrom,
    pageTo: kept.pageTo,
    location: kept.location,
    quote: kept.quote,
    ...(now.yourNoteAt && { yourNoteAt: now.yourNoteAt }),
  };
  return changed
    ? { ...asMinted, check: "found", checkReason: null }
    : { ...asMinted, check, checkReason: now.checkReason };
}
