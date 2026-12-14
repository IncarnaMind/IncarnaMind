import { matchingTerms } from "../answers/citing";
import type { Citation, CitationLocation } from "../api";
import type { WindowedPassage } from "../documents/search";
import type { AgentPassage } from "./access";
import {
  formatCitedTimedText,
  formatCitedWindow,
  type PassageCiteRegistry,
  type PassagePlace,
} from "./passageCites";

export const PASSAGE_CHARS = 1200;

/** The part of a Passage's text an agent gets: all of it, or `PASSAGE_CHARS` around `quote`. */
export function excerptWindow(text: string, quote: string | null) {
  if (text.length <= PASSAGE_CHARS) return { start: 0, end: text.length };
  const at = quote ? Math.max(0, text.indexOf(quote)) : 0;
  const centre = at + (quote?.length ?? 0) / 2;
  const start = Math.max(
    0,
    Math.min(text.length - PASSAGE_CHARS, Math.round(centre - PASSAGE_CHARS / 2)),
  );
  return { start, end: start + PASSAGE_CHARS };
}

export function excerpt(text: string, quote: string | null): string {
  const { start, end } = excerptWindow(text, quote);
  if (start === 0 && end === text.length) return text;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

export interface PassageWindowFormatterDeps {
  passageReading(
    passage: WindowedPassage,
    window: { start: number; end: number },
  ): { location: string | null; timedText?: string };
  notCited(passageId: string): boolean;
  indexPassage(
    pairingId: string,
    passageId: string,
    contentHash: string,
    text: string,
    place: PassagePlace,
  ): ReturnType<PassageCiteRegistry["indexPassage"]>;
  placeOf(passage: WindowedPassage): PassagePlace;
  bestSentence(text: string, terms: readonly string[]): string | null;
  citeSentence(passage: WindowedPassage, sentence: string | null): Citation | null;
  label(
    location: CitationLocation | null,
    pageFrom: number | null,
    pageTo: number | null,
    documentId: string,
    quote: string,
  ): string | null;
}

/** Formats one Passage window for an agent result, attaching sentence cite handles when cited (#4232). */
export function formatAgentPassageWindow(
  deps: PassageWindowFormatterDeps,
  pairingId: string,
  passage: WindowedPassage,
  window: { start: number; end: number },
  cited: boolean,
  foundLocation?: string | null,
  rawTextShown?: string,
): AgentPassage {
  const reading = deps.passageReading(passage, window);
  let textShown =
    rawTextShown ??
    (window.start === 0 && window.end === passage.text.length
      ? passage.text
      : `${window.start > 0 ? "…" : ""}${passage.text.slice(window.start, window.end).trim()}${window.end < passage.text.length ? "…" : ""}`);
  let timedShown = reading.timedText;
  if (cited && !deps.notCited(passage.passageId)) {
    const indexed = deps.indexPassage(
      pairingId,
      passage.passageId,
      passage.contentHash,
      passage.text,
      deps.placeOf(passage),
    );
    textShown = formatCitedWindow(passage.text, window.start, window.end, indexed, true);
    if (timedShown !== undefined) {
      timedShown = formatCitedTimedText(timedShown, indexed);
    }
  }
  return {
    passageId: passage.passageId,
    documentId: passage.documentId,
    document: passage.documentName,
    ...(timedShown !== undefined && { timedText: timedShown }),
    location: foundLocation !== undefined ? foundLocation : reading.location,
    text: textShown,
  };
}

/** Formats a Passage as a search result around `quote` or the best matching sentence. */
export function formatSearchPassage(
  deps: PassageWindowFormatterDeps,
  pairingId: string,
  passage: WindowedPassage,
  terms: readonly string[],
  cited: boolean,
  quote?: string,
  ownStart = 0,
  best?: Citation | null,
): AgentPassage {
  const trimmed = ownStart > 0 && ownStart < passage.text.length;
  const own = trimmed ? passage.text.slice(ownStart) : passage.text;
  const quoted = quote === undefined ? null : deps.citeSentence(passage, quote);
  const known = !trimmed && best !== undefined;
  const ownSentence = quoted?.check === "found" || known ? null : deps.bestSentence(own, terms);
  const ownMatch = ownSentence !== null && matchingTerms(terms, ownSentence).length > 0;
  const citation =
    quoted?.check === "found"
      ? quoted
      : known
        ? best
        : deps.citeSentence(
            passage,
            ownMatch ? ownSentence : deps.bestSentence(passage.text, terms),
          );
  const found = citation?.check === "found" ? citation : null;
  const useOwn = trimmed && quoted?.check !== "found" && ownMatch;
  const subWindow = excerptWindow(useOwn ? own : passage.text, found?.quote ?? null);
  const window = useOwn
    ? { start: ownStart + subWindow.start, end: ownStart + subWindow.end }
    : subWindow;
  return formatAgentPassageWindow(
    deps,
    pairingId,
    passage,
    window,
    cited,
    found
      ? deps.label(found.location, found.pageFrom, found.pageTo, passage.documentId, found.quote)
      : undefined,
    excerpt(useOwn ? own : passage.text, found?.quote ?? null),
  );
}

/** Binds Passage window and search formatting to one `createAgentAccess` instance (#4232). */
export function createPassageWindowFormatter(deps: PassageWindowFormatterDeps) {
  return {
    formatPassageWindow: (
      pairing: { id: string },
      passage: WindowedPassage,
      window: { start: number; end: number },
      cited: boolean,
      foundLocation?: string | null,
      rawTextShown?: string,
    ): AgentPassage =>
      formatAgentPassageWindow(
        deps,
        pairing.id,
        passage,
        window,
        cited,
        foundLocation,
        rawTextShown,
      ),
    asResult: (
      pairing: { id: string },
      passage: WindowedPassage,
      terms: readonly string[],
      cited: boolean,
      quote?: string,
      ownStart = 0,
      best?: Citation | null,
    ): AgentPassage =>
      formatSearchPassage(deps, pairing.id, passage, terms, cited, quote, ownStart, best),
  };
}
/** Memoizes `(terms, passage)` window lookups across one `withPassages` batch. */
export function memoizePassageWindow(
  compute: (
    passage: WindowedPassage,
    terms: readonly string[],
  ) => { start: number; end: number; location?: string | null },
) {
  const cache = new WeakMap<
    readonly string[],
    Map<WindowedPassage, { start: number; end: number; location?: string | null }>
  >();
  return (passage: WindowedPassage, terms: readonly string[]) => {
    let byPassage = cache.get(terms);
    if (!byPassage) {
      byPassage = new Map();
      cache.set(terms, byPassage);
    }
    const hit = byPassage.get(passage);
    if (hit) return hit;
    const computed = compute(passage, terms);
    byPassage.set(passage, computed);
    return computed;
  };
}
