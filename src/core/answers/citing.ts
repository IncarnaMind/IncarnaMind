/**
 * Citing from the User's own writing: what writing suggestions (#282) use,
 * and what Cite… in the note (#281) and the checks of the User's sentences
 * (#96) are to share. Two steps, each as Answers do them:
 *
 * - `findPassages`: the Passages a piece of the User's text is about, from
 *   the Documents of a Search scope, found by the document-search Tool
 *   (keyword search, then the reranker; ADR-0009), best first, each with its
 *   Location and the words of the text it holds.
 * - `citeQuote`: a Citation of a quote from one of those Passages, checked at
 *   once by the Citation check (see ./citations): cited at the quote's own
 *   Unit, or two, within the Passage, so its Location is as narrow as the
 *   quote. "Found" means the quote is word for word at that Location, never
 *   that it supports the User's sentence.
 */
import { locationOf, quoteInUnits } from "../../shared/locations";
import { sentenceSpansByLine } from "../../shared/sentences";
import { sameRun } from "../../shared/units";
import type { Citation, CitationLocation, FoundPassage } from "../api";
import type { CitationSource } from "../documents";
import { keywordTerms, keywordText } from "../documents/keywords";
import type { PageText } from "../documents/passages";
import type { WindowedPassage } from "../documents/search";
import {
  checkCitation,
  cleanQuote,
  locateQuote,
  type Matching,
  matchingOf,
  type PageRange,
} from "./citations";
import { nearIn, nearPassage } from "./longUnitPlace";
import { quoteAsIn } from "./quoteAsIn";

/** What citing needs from Documents: Answers' search, and what Citations point to. */
export interface CitingDocuments {
  /** The document-search Tool over these Documents (null: every Document), as Answers search. */
  search(
    query: string,
    documentIds: readonly string[] | null,
    signal?: AbortSignal,
    background?: boolean,
  ): Promise<WindowedPassage[]>;
  /** A Passage and its Document, deleted or not; null if unknown. */
  citationSource(passageId: string): CitationSource | null;
  /** The stored text of one version of a Document's Units, from `from` to `to` (both null: all). */
  pageTexts(
    documentId: string,
    contentHash: string,
    from: number | null,
    to: number | null,
  ): readonly PageText[];
}

/** A Passage found for the User's text. */
export type { FoundPassage } from "../api";

export interface Citing {
  /**
   * The Passages `text` is about, of these Documents (null: every Document),
   * best first. `background`: no one is waiting on it (a writing suggestion),
   * so it uses only flows already allowed, asking never.
   */
  findPassages(
    text: string,
    documentIds: readonly string[] | null,
    signal?: AbortSignal,
    background?: boolean,
  ): Promise<FoundPassage[]>;
  /**
   * A Citation of the words of a Passage that best match `text` (#281): the sentence holding
   * most of its terms, else the Passage's whole text; null for a Passage that
   * no longer exists.
   */
  citeBest(passageId: string, text: string): Citation | null;
  /**
   * A Citation of `quote` in the Passage, checked now (`check` is never
   * "checking"); null for a Passage that doesn't exist. When `at` gives the
   * quote's UTF-16 span in the Passage's text, narrows a repeated quote across
   * a multi-Unit Passage to that exact Unit (or consecutive pair).
   */
  citeQuote(passageId: string, quote: string, at?: { start: number; end: number }): Citation | null;
  /**
   * A Citation of `quote` in the Passage's Unit `page` at `at`, its character range in that Unit,
   * checked: a Transcript cue's own time. Null for a Passage or Unit that doesn't exist, or whose
   * text doesn't hold the range.
   */
  citeUnit(
    passageId: string,
    quote: string,
    page: number,
    at: { start: number; end: number },
  ): Citation | null;
  /**
   * Keeps how quotes are matched in a version's text (`matchingOf`), worked out from all of it
   * elsewhere: a large Document's, read in parts, so citing it reads it whole no more (#4392).
   */
  keepMatching(documentId: string, contentHash: string, matching: Matching): void;
  /** Where a Passage is, as a Citation of all of it would say; null as for `FoundPassage.location`. */
  locate(
    passage: Pick<
      WindowedPassage,
      "documentId" | "documentKind" | "contentHash" | "pageFrom" | "pageTo"
    >,
  ): CitationLocation | null;
}

/** How many Document versions' matching rules (see `matchingOf`) are kept, the latest used. */
const MATCHINGS_KEPT = 16;

const HAN = /\p{Script=Han}/u;

/**
 * The terms of a search (`keywordTerms`) that a text holds, each once, in
 * order: as words; a Chinese term as characters, wherever they are, since
 * the same characters split into other words in another sentence ("绿地多的"
 * gives 绿|地|多, "城市绿地" 城市|绿地).
 */
export function matchingTerms(terms: readonly string[], text: string): string[] {
  const words = keywordText(text);
  const spaced = ` ${words} `;
  const characters = words.replaceAll(" ", "");
  return terms.filter((term) =>
    HAN.test(term) ? characters.includes(term.replaceAll(" ", "")) : spaced.includes(` ${term} `),
  );
}

/**
 * The sentence of `text` that holds most of `wanted`'s terms, whole; with none
 * holding one, the text itself. The shortest sentence wins a tie, so a quote
 * cites the words that match rather than a paragraph around them (#281).
 */
export function bestQuote(text: string, wanted: string): string {
  const { start, end } = bestSpan(text, wanted);
  return text.slice(start, end);
}

function bestSpan(text: string, wanted: string): { start: number; end: number } {
  const whole = { start: 0, end: text.length };
  const terms = matchingTerms(keywordTerms(wanted), text);
  if (terms.length === 0) return whole;
  const scored = sentenceSpansByLine(text)
    .map(({ from, to }) => ({
      from,
      to,
      held: matchingTerms(terms, text.slice(from, to)).length,
    }))
    .filter((sentence) => sentence.held > 0)
    .sort((a, b) => b.held - a.held || a.to - a.from - (b.to - b.from));
  const best = scored[0];
  if (!best) return whole;
  // A line of marks alone, a code block's "```", isn't among a sentence's words.
  const marks = /(?:\n[^\p{L}\p{N}\n]*)+$/u.exec(text.slice(best.from, best.to));
  return { start: best.from, end: best.to - (marks?.[0].length ?? 0) };
}

function spanInUnits(
  units: readonly PageText[],
  passageText: string,
  at: { start: number; end: number },
): { page: number; at: { start: number; end: number } } | PageRange | null {
  if (at.start < 0 || at.end <= at.start || at.end > passageText.length) return null;
  const parts: { unit: PageText; offset: number; end: number; lead: number }[] = [];
  let laid = "";
  for (const unit of units) {
    const trimmed = unit.text.trim();
    if (!trimmed) continue;
    if (laid.length > 0) laid += "\n\n";
    const offset = laid.length;
    laid += trimmed;
    parts.push({
      unit,
      offset,
      end: laid.length,
      lead: unit.text.length - unit.text.trimStart().length,
    });
  }
  const base = laid.indexOf(passageText);
  if (base < 0 || laid.indexOf(passageText, base + 1) >= 0) return null;
  const from = base + at.start;
  const to = base + at.end;
  const covered = parts.filter((part) => part.offset < to && part.end > from);
  const [first, second] = covered;
  if (!first || first.unit.page === null || covered.length > 2) return null;
  if (!second) {
    return {
      page: first.unit.page,
      at: { start: first.lead + (from - first.offset), end: first.lead + (to - first.offset) },
    };
  }
  if (second.unit.page !== first.unit.page + 1 || !sameRun(first.unit, second.unit)) return null;
  return { pageFrom: first.unit.page, pageTo: second.unit.page };
}

export function createCiting(documents: CitingDocuments): Citing {
  const matchings = new Map<string, ReturnType<typeof matchingOf>>();
  /** How quotes are matched in a Document version's text: worked out once from all of it. */
  const keep = (key: string, matching: Matching) => {
    matchings.delete(key);
    matchings.set(key, matching);
    const oldest = matchings.keys().next().value;
    if (matchings.size > MATCHINGS_KEPT && oldest !== undefined) matchings.delete(oldest);
    return matching;
  };
  const matchingFor = (source: Pick<CitationSource, "documentId" | "contentHash">) => {
    const key = `${source.documentId}\n${source.contentHash}`;
    return keep(
      key,
      matchings.get(key) ??
        matchingOf(documents.pageTexts(source.documentId, source.contentHash, null, null)),
    );
  };

  /** The stored text of these Units of the Passage's version: every Unit when the range is null. */
  const unitsOf = (source: CitationSource, range: PageRange) =>
    documents.pageTexts(source.documentId, source.contentHash, range.pageFrom, range.pageTo);

  const citationOf = (
    source: CitationSource,
    own: PageRange,
    range: PageRange,
    quote: string,
    matching: ReturnType<typeof matchingOf>,
  ): Citation => {
    const pages = unitsOf(source, range);
    const result = checkCitation({
      quote,
      range,
      passage: own,
      documentDeleted: source.documentDeleted,
      pages,
      ...matching,
    });
    const hasUnits = own.pageFrom !== null && own.pageTo !== null;
    // A scan's unsure word was still found: its place is where the quote is (#535).
    const held = result.check === "found" || result.checkReason === "unsure-word";
    const location: CitationLocation | null = !hasUnits
      ? null
      : pages.length > 0
        ? locationOf(pages, held ? quotePlace(pages, quote, matching) : null)
        : source.documentKind === "pdf" && range.pageFrom !== null && range.pageTo !== null
          ? { kind: "page", from: range.pageFrom, to: range.pageTo }
          : null;
    return citationObject(source, range, quote, result, location);
  };

  /** Where the quote is; looked for near a place, that place: the Unit's Location is the same anywhere. */
  const quotePlace = (pages: readonly PageText[], quote: string, matching: Matching) =>
    matching.near ? [matching.near] : quoteInUnits(pages, quote, matching);

  const citationObject = (
    source: CitationSource,
    range: PageRange,
    quote: string,
    result: ReturnType<typeof checkCitation>,
    location: CitationLocation | null,
  ): Citation => ({
    passageId: source.passageId,
    documentId: source.documentId,
    documentName: source.documentName,
    contentHash: source.contentHash,
    pageFrom: range.pageFrom,
    pageTo: range.pageTo,
    location,
    quote,
    ...(source.yourNoteAt && { yourNoteAt: source.yourNoteAt }),
    ...result,
  });

  /** Where a Passage is, as a Citation of all of it would say. */
  const passageLocation: Citing["locate"] = (passage) => {
    if (passage.pageFrom === null || passage.pageTo === null) return null;
    const units = documents.pageTexts(
      passage.documentId,
      passage.contentHash,
      passage.pageFrom,
      passage.pageTo,
    );
    if (units.length > 0) return locationOf(units, null);
    return passage.documentKind === "pdf"
      ? { kind: "page", from: passage.pageFrom, to: passage.pageTo }
      : null;
  };

  const citeUnit: Citing["citeUnit"] = (passageId, given, page, at) => {
    const source = documents.citationSource(passageId);
    if (!source) return null;
    const own: PageRange = { pageFrom: source.pageFrom, pageTo: source.pageTo };
    if (own.pageFrom === null || own.pageTo === null) return null;
    if (page < own.pageFrom || page > own.pageTo) return null;
    const quote = cleanQuote(given);
    const matching = matchingFor(source);
    const pages = documents.pageTexts(source.documentId, source.contentHash, page, page);
    const unit = pages[0];
    if (!unit || at.start < 0 || at.end < at.start || at.end > unit.text.length) return null;
    const holds =
      quoteInUnits([{ ...unit, text: unit.text.slice(at.start, at.end) }], quote, {
        lostLigatures: matching.lostLigatures ?? false,
      }) !== null;
    const result = checkCitation({
      quote,
      range: { pageFrom: page, pageTo: page },
      passage: own,
      documentDeleted: source.documentDeleted,
      pages,
      ...matching,
      near: nearIn(pages, at.start, at.end),
    });
    const checked = holds
      ? result
      : { check: "not-found" as const, checkReason: "quote-not-on-pages" as const };
    const location = checked.check === "found" ? locationOf(pages, [at]) : null;
    return citationObject(source, { pageFrom: page, pageTo: page }, quote, checked, location);
  };

  const citeQuote: Citing["citeQuote"] = (passageId, given, at) => {
    const source = documents.citationSource(passageId);
    if (!source) return null;
    const own: PageRange = { pageFrom: source.pageFrom, pageTo: source.pageTo };
    const hasUnits = own.pageFrom !== null && own.pageTo !== null;
    const units = unitsOf(source, own);
    // A Passage of one Unit: whichever place of the quote in it is found, it cites the same.
    const near =
      units.length === 1 && units[0]?.page === own.pageFrom && own.pageFrom === own.pageTo
        ? nearPassage(units, source.text, at)
        : undefined;
    const matching = { ...matchingFor(source), near };
    const quote = quoteAsIn(units, cleanQuote(given), matching, source.obsidianVault);
    let range: PageRange | null =
      hasUnits && quote !== "" ? (near ? own : locateQuote(units, quote, matching)) : null;
    if (!range && hasUnits && quote !== "" && at) {
      const placed = spanInUnits(units, source.text, at);
      if (placed && "page" in placed) {
        const single = citeUnit(passageId, given, placed.page, placed.at);
        if (single?.check === "found") return single;
        range = { pageFrom: placed.page, pageTo: placed.page };
      } else if (placed) {
        range = placed;
      }
    }
    return citationOf(source, own, range ?? own, quote, matching);
  };

  return {
    keepMatching(documentId, contentHash, matching) {
      keep(`${documentId}\n${contentHash}`, matching);
    },

    async findPassages(text, documentIds, signal, background = false) {
      const found = await documents.search(text, documentIds, signal, background);
      const terms = keywordTerms(text);
      const best = (passage: WindowedPassage) => passage.rank ?? Number.POSITIVE_INFINITY;
      return [...found]
        .sort((a, b) => best(a) - best(b))
        .map((passage) => ({
          passageId: passage.passageId,
          documentId: passage.documentId,
          documentName: passage.documentName,
          documentKind: passage.documentKind,
          pageFrom: passage.pageFrom,
          pageTo: passage.pageTo,
          location: passageLocation(passage),
          text: passage.text,
          // The sentence Cite… would store, so a list can show what choosing it cites.
          quote: bestQuote(passage.text, text),
          notCited: documents.citationSource(passage.passageId)?.notCited ?? false,
          relevance: passage.relevance ?? null,
          matches: matchingTerms(terms, passage.text),
        }));
    },

    citeQuote,

    citeBest(passageId, text) {
      const source = documents.citationSource(passageId);
      // The User's workings, and a Document gone since, are never cited: no quote is offered.
      if (!source || source.notCited || source.documentDeleted) return null;
      const at = bestSpan(source.text, text);
      return citeQuote(passageId, source.text.slice(at.start, at.end), at);
    },

    citeUnit,

    locate: passageLocation,
  };
}
