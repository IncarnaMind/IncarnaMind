import { matchingTerms } from "../answers/citing";
import type { Citation, CitationLocation } from "../api";
import type { WindowedPassage } from "../documents/search";
import type { AgentAccessDeps, AgentPassage } from "./access";
import type { AdmittedPairing } from "./access/noteTypes";
import {
  formatCitedTimedText,
  formatCitedWindow,
  type PassageCiteRegistry,
  type PassagePlace,
} from "./passageCites";

export const PASSAGE_CHARS = 1200;

export const isLocatedCitation = (citation: Citation | null | undefined): citation is Citation =>
  citation != null &&
  (citation.check === "found" ||
    (citation.check === "cant-check" && citation.checkReason === "unsure-word"));

/** The quote a window is centred on: an unsure-word quote already inside the first window keeps the start. */
export const windowQuoteOf = (text: string, citation: Citation | null): string | null => {
  if (!citation) return null;
  if (citation.check === "found") return citation.quote;
  const at = text.indexOf(citation.quote);
  return at >= 0 && at + citation.quote.length <= PASSAGE_CHARS ? null : citation.quote;
};

/**
 * What a search result's window centres on: its quote, when the window holds it with a term of the
 * search; else the first term of the search the text holds, past where any quote starts. A sheet's
 * wide row is one sentence far longer than the window, or cut into short ones, and its middle or
 * its start could leave out the figure searched for (#3963).
 */
function focusOf(
  source: string,
  quote: string | null,
  terms: readonly string[],
): { quote: string | null; at?: number } {
  if (quote !== null && quote.length <= PASSAGE_CHARS && matchingTerms(terms, quote).length > 0)
    return { quote };
  const from = quote === null ? 0 : Math.max(0, source.indexOf(quote));
  for (const term of matchingTerms(terms, source)) {
    const at = wordAt(source, term, from);
    if (at >= 0) return { quote: source.slice(at, at + term.length), at };
  }
  return { quote };
}

/** Where `term` is in `source` from `from` on as a whole word, as `matchingTerms` matches it. */
function wordAt(source: string, term: string, from: number): number {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = /\p{Script=Han}/u.test(term)
    ? escaped
    : `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`;
  const pattern = new RegExp(whole, "giu");
  pattern.lastIndex = from;
  return pattern.exec(source)?.index ?? -1;
}

/**
 * The part of a Passage's text an agent gets: all of it, or `PASSAGE_CHARS` around `quote`, the
 * one at `at` where the text holds it in more than one place.
 */
export function excerptWindow(text: string, quote: string | null, at?: number) {
  if (text.length <= PASSAGE_CHARS) return { start: 0, end: text.length };
  at ??= quote ? Math.max(0, text.indexOf(quote)) : 0;
  const centre = at + (quote?.length ?? 0) / 2;
  const start = Math.max(
    0,
    Math.min(text.length - PASSAGE_CHARS, Math.round(centre - PASSAGE_CHARS / 2)),
  );
  return { start, end: start + PASSAGE_CHARS };
}

export function excerpt(text: string, quote: string | null, at?: number): string {
  const { start, end } = excerptWindow(text, quote, at);
  if (start === 0 && end === text.length) return text;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/** A Passage as an agent reads it: its place, a Transcript's text with times, its text marked. */
export interface PassageReading {
  location: string | null;
  timedText?: string;
  /**
   * Marks `shown`, the part of a Passage from `start` on, centred on its offset `focus` where a
   * search centred it: a sheet's rows (#3963), and words read from a picture (#5038).
   */
  marked?: (shown: string, start: number, focus?: number) => string;
}

type Span = { start: number; end: number };
type Focus = { quote: string; at: number };

export interface PassageWindowFormatterDeps {
  passageReading(passage: WindowedPassage, window: Span): PassageReading;
  speakerFocus?(passage: WindowedPassage, terms: readonly string[]): Focus | null;
  notCited(passageId: string): boolean;
  /** The folder that tells the Document from another of its name the pairing reaches. */
  folderBeside?(pairing: AdmittedPairing, documentId: string): string | undefined;
  indexPassage: PassageCiteRegistry["indexPassage"];
  placeOf(passage: WindowedPassage): PassagePlace;
  bestSentence(text: string, terms: readonly string[], around?: readonly string[]): string | null;
  citeSentence(passage: WindowedPassage, sentence: string | null, at?: Span): Citation | null;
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
  focus?: number,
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
      passage.documentKind,
    );
    textShown = formatCitedWindow(passage.text, window.start, window.end, indexed, true);
    if (timedShown !== undefined) {
      timedShown = formatCitedTimedText(timedShown, indexed);
    }
  }
  if (reading.marked) textShown = reading.marked(textShown, window.start, focus);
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
  const speaker =
    quote === undefined && !known && matchingTerms(terms, passage.text).length === 0
      ? (deps.speakerFocus?.(passage, terms) ?? null)
      : null;
  const skipBest = isLocatedCitation(quoted) || known || speaker !== null;
  const ownSentence = skipBest ? null : deps.bestSentence(own, terms);
  const ownMatch = ownSentence !== null && matchingTerms(terms, ownSentence).length > 0;
  const citation = isLocatedCitation(quoted)
    ? quoted
    : known
      ? best
      : deps.citeSentence(
          passage,
          speaker ? speaker.quote : ownMatch ? ownSentence : deps.bestSentence(passage.text, terms),
          speaker ? { start: speaker.at, end: speaker.at + speaker.quote.length } : undefined,
        );
  const found = isLocatedCitation(citation) ? citation : null;
  const useOwn = trimmed && !isLocatedCitation(quoted) && ownMatch;
  const shownSource = useOwn ? own : passage.text;
  const focus = speaker ?? focusOf(shownSource, windowQuoteOf(shownSource, found), terms);
  const sub = excerptWindow(shownSource, focus.quote, focus.at);
  const window = useOwn ? { start: ownStart + sub.start, end: ownStart + sub.end } : sub;
  const place = found
    ? deps.label(found.location, found.pageFrom, found.pageTo, passage.documentId, found.quote)
    : undefined;
  const focusPos =
    focus.quote === null
      ? undefined
      : (useOwn ? ownStart : 0) +
        (focus.at ?? Math.max(0, shownSource.indexOf(focus.quote))) +
        Math.floor(focus.quote.length / 2);
  return formatAgentPassageWindow(
    deps,
    pairingId,
    passage,
    window,
    cited,
    place,
    excerpt(shownSource, focus.quote, focus.at),
    focusPos,
  );
}

/** The label of where `quote` is in a Passage; undefined where it can't be placed. */
export function quoteLocation(
  deps: PassageWindowFormatterDeps,
  passage: WindowedPassage,
  quote: string,
): string | null | undefined {
  const citation = deps.citeSentence(passage, quote);
  return isLocatedCitation(citation)
    ? deps.label(
        citation.location,
        citation.pageFrom,
        citation.pageTo,
        passage.documentId,
        citation.quote,
      )
    : undefined;
}

/** Window and Citation label for a Passage's best-matching sentence in a Check task. */
export function searchPassageWindow(
  deps: PassageWindowFormatterDeps,
  passage: WindowedPassage,
  terms: readonly string[],
  around?: readonly string[],
): { start: number; end: number; location: string | null | undefined } {
  const citation = deps.citeSentence(passage, deps.bestSentence(passage.text, terms, around));
  const found = isLocatedCitation(citation) ? citation : null;
  return {
    ...excerptWindow(passage.text, windowQuoteOf(passage.text, found)),
    location: found
      ? deps.label(found.location, found.pageFrom, found.pageTo, passage.documentId, found.quote)
      : undefined,
  };
}

/** `folderBeside` for what each call's pairing reaches, read once a call. */
export function sameNamedFolders(
  { placed }: Pick<AgentAccessDeps, "placed">,
  scopeOf: (pairing: AdmittedPairing, folderIds: undefined) => string[],
) {
  const reachOf = new WeakMap<AdmittedPairing, ReadonlySet<string>>();
  return (pairing: AdmittedPairing, documentId: string): string | undefined =>
    placed?.folderAmongAlike(documentId, () => {
      const reach = reachOf.get(pairing) ?? new Set(scopeOf(pairing, undefined));
      reachOf.set(pairing, reach);
      return reach;
    });
}

/** Binds Passage window and search formatting to one `createAgentAccess` instance (#4232). */
export function createPassageWindowFormatter(deps: PassageWindowFormatterDeps) {
  const placed = (pairing: AdmittedPairing, passage: AgentPassage): AgentPassage => {
    const folder = deps.folderBeside?.(pairing, passage.documentId);
    if (folder === undefined) return passage;
    const { passageId, documentId, document, ...rest } = passage;
    return { passageId, documentId, document, folder, ...rest };
  };
  return {
    formatPassageWindow: (
      pairing: AdmittedPairing,
      passage: WindowedPassage,
      window: { start: number; end: number },
      cited: boolean,
      foundLocation?: string | null,
      rawTextShown?: string,
    ): AgentPassage =>
      placed(
        pairing,
        formatAgentPassageWindow(
          deps,
          pairing.id,
          passage,
          window,
          cited,
          foundLocation,
          rawTextShown,
        ),
      ),
    asResult: (
      pairing: AdmittedPairing,
      passage: WindowedPassage,
      terms: readonly string[],
      cited: boolean,
      quote?: string,
      ownStart = 0,
      best?: Citation | null,
    ): AgentPassage =>
      placed(
        pairing,
        formatSearchPassage(deps, pairing.id, passage, terms, cited, quote, ownStart, best),
      ),
    locationOf: (passage: WindowedPassage, quote: string) => quoteLocation(deps, passage, quote),
    windowFor: (passage: WindowedPassage, terms: readonly string[]) =>
      searchPassageWindow(deps, passage, terms),
    batchWindowFor: () =>
      memoizePassageWindow(
        (passage: WindowedPassage, terms: readonly string[], around?: readonly string[]) =>
          searchPassageWindow(deps, passage, terms, around),
      ),
  };
}
/** Memoizes `(terms, passage)` window lookups across one `withPassages` batch, `around` going with its `terms`. */
export function memoizePassageWindow(
  compute: (
    passage: WindowedPassage,
    terms: readonly string[],
    around?: readonly string[],
  ) => { start: number; end: number; location?: string | null },
) {
  const cache = new WeakMap<
    readonly string[],
    Map<WindowedPassage, { start: number; end: number; location?: string | null }>
  >();
  return (passage: WindowedPassage, terms: readonly string[], around?: readonly string[]) => {
    let byPassage = cache.get(terms);
    if (!byPassage) {
      byPassage = new Map();
      cache.set(terms, byPassage);
    }
    const hit = byPassage.get(passage);
    if (hit) return hit;
    const computed = compute(passage, terms, around);
    byPassage.set(passage, computed);
    return computed;
  };
}
