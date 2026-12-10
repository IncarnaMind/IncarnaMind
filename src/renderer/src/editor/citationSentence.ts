import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { BLOCK_ID_ATTRIBUTE, CALCULATED_FIGURE_NODE } from "../../../core/api";
import { INLINE_NODE, sentenceSpans } from "../../../shared/sentences";
import { paragraphPlaces } from "./claimChecks";

export interface CitationSentenceSpan {
  blockId: string;
  before: string;
  sentence: string;
  after: string;
}

const stripInline = (text: string) => text.replaceAll(INLINE_NODE, "");

// Update-the-sentence only (#4292): keeps an abbreviation or initialism inside the cited sentence's
// carried span without altering the shared splitter (`src/shared/sentences.ts`) that Checks use.
const UPDATE_ABBREVIATION =
  /(?:^|\s)(?:approx|dept|sept|gov|sen|capt|sgt|assn|bros|natl|intl|misc)\.$/iu;
const UPDATE_MONTH = /(?:^|\s)(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.$/u;
const UPDATE_NUMBERED_REF = /(?:^|\s)(?:sec|art|ch|vol|rev|est|min|max|par|para|ref)\.$/iu;
const UPDATE_INITIALISM = /(?:^|[\s(])(?:[A-Za-z]\.){2,}$/u;
const UPDATE_INITIALISM_CONT =
  /^(?:[\p{Lu}]{2,}\b|(?:Treasury|Department|Dept\.?|Supreme|District|Federal|Reserve|Senate|Congress|House|Court|Code|Dollar|Dollars|Government|Securities|Bank|Patent|Trademark|Customs|Constitution|Attorney|Postal|Census|Copyright|Citizenship|Immigration|GAAP)\b)/u;
const CASE_DECISION = /^\p{Lu}[\p{L}\d.'’-]*\s+(?:v\.|vs\.)\s+\p{Lu}/u;
const TITLE_WORD = /^[\p{Lu}\d][\p{L}\d.'’-]*$/u;
const TITLE_CONNECTOR = /^(?:of|the|and|for|&)$/;
const TRAILING_SENTENCE_PUNCT = /[.!?]["'”’)）\]]*$/u;

function isTitleOnlyTail(next: string): boolean {
  const body = next.replace(TRAILING_SENTENCE_PUNCT, "").trim();
  if (body === "") return false;
  const words = body.split(/\s+/u);
  return (
    TITLE_WORD.test(words[0] ?? "") &&
    words.every((word) => TITLE_WORD.test(word) || TITLE_CONNECTOR.test(word))
  );
}

function continuesAfterInitialism(before: string, next: string): boolean {
  if (!/^\p{Lu}/u.test(next)) return true;
  const lead = before.replace(UPDATE_INITIALISM, "").trim();
  if (lead === "" || !/\s/u.test(lead)) return true;
  return UPDATE_INITIALISM_CONT.test(next) || isTitleOnlyTail(next);
}

function mergeUpdateAbbreviationSpans(
  lineText: string,
  spans: readonly { from: number; to: number }[],
): { from: number; to: number }[] {
  const merged: { from: number; to: number }[] = [];
  for (const span of spans) {
    const prev = merged.at(-1);
    if (prev) {
      const before = stripInline(lineText.slice(prev.from, prev.to)).trim();
      const after = stripInline(lineText.slice(span.from, span.to)).trim();
      const join =
        UPDATE_ABBREVIATION.test(before) ||
        UPDATE_MONTH.test(before) ||
        (UPDATE_NUMBERED_REF.test(before) && /^\d/u.test(after)) ||
        (UPDATE_INITIALISM.test(before) &&
          !CASE_DECISION.test(after) &&
          continuesAfterInitialism(before, after));
      if (join) {
        prev.to = span.to;
        continue;
      }
    }
    merged.push({ from: span.from, to: span.to });
  }
  return merged;
}

/**
 * Finds the sentence span on the same hard-break line as `at`. A Citation that leads its Block or
 * hard-break line attaches to the sentence following it on that line rather than returning null or
 * pulling in the previous line (#4292).
 */
function spanForCitation(
  text: string,
  at: number,
  figures: readonly number[],
  mergeAbbreviations: boolean,
): { from: number; to: number; sentenceFrom: number } | null {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const nextBreak = text.indexOf("\n", at);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const lineText = text.slice(lineStart, lineEnd);
  const localAt = at - lineStart;
  const lineFigures = figures
    .filter((place) => place >= lineStart && place < lineEnd)
    .map((place) => place - lineStart);
  const rawSpans = sentenceSpans(lineText, lineFigures);
  const spans = mergeAbbreviations ? mergeUpdateAbbreviationSpans(lineText, rawSpans) : rawSpans;
  const containing = spans.find((each) => each.from <= localAt && localAt < each.to);
  if (containing) {
    return {
      from: lineStart + containing.from,
      to: lineStart + containing.to,
      sentenceFrom: lineStart + containing.from,
    };
  }
  const following = spans.find((each) => each.from > localAt);
  if (!following) return null;
  const leadingOnly = stripInline(lineText.slice(0, following.from)).trim() === "";
  return {
    from: lineStart + Math.min(localAt, following.from),
    to: lineStart + following.to,
    sentenceFrom: leadingOnly ? lineStart : lineStart + Math.min(localAt, following.from),
  };
}

function sentenceRangeAt(
  doc: ProseMirrorNode,
  pos: number,
  mergeAbbreviations: boolean,
): { from: number; to: number; text: string } | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.depth === 0) return null;
  const places = paragraphPlaces($pos.parent, $pos.before());
  const at = places.inline.find((each) => each.pos === pos)?.at;
  if (at === undefined) return null;
  const figures = places.inline.flatMap(({ node, at: place }) =>
    node.type.name === CALCULATED_FIGURE_NODE ? [place] : [],
  );
  const span = spanForCitation(places.text, at, figures, mergeAbbreviations);
  if (!span) return null;
  const from = places.starts[span.from];
  const to = places.ends[span.to - 1];
  return from === undefined || to === undefined
    ? null
    : { from, to, text: places.text.slice(span.from, span.to) };
}

/**
 * The sentence an inline node at `pos` is in, as checks read sentences, with its text as they read
 * it; null outside a paragraph's text.
 */
export function sentenceAround(
  doc: ProseMirrorNode,
  pos: number,
): { from: number; to: number; text: string } | null {
  return sentenceRangeAt(doc, pos, false);
}

/** Update-the-sentence variant of `sentenceAround` that keeps abbreviations inside the span (#4292). */
export function sentenceForUpdate(
  doc: ProseMirrorNode,
  pos: number,
): { from: number; to: number; text: string } | null {
  return sentenceRangeAt(doc, pos, true);
}

/**
 * The cited Block id and exact prose before, inside, and after the sentence around `pos` (#4285),
 * matching the Block prose `updateCitationGuard` reads from Yjs.
 */
export function citationSentenceSpan(
  doc: ProseMirrorNode,
  pos: number,
): CitationSentenceSpan | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.depth === 0) return null;
  const rawId: unknown = $pos.parent.attrs[BLOCK_ID_ATTRIBUTE];
  if (typeof rawId !== "string" || rawId === "") return null;
  const places = paragraphPlaces($pos.parent, $pos.before());
  const at = places.inline.find((each) => each.pos === pos)?.at;
  if (at === undefined) return null;
  const figures = places.inline.flatMap(({ node, at: place }) =>
    node.type.name === CALCULATED_FIGURE_NODE ? [place] : [],
  );
  const span = spanForCitation(places.text, at, figures, true);
  if (!span) return null;
  return {
    blockId: rawId,
    before: stripInline(places.text.slice(0, span.sentenceFrom)),
    sentence: stripInline(places.text.slice(span.sentenceFrom, span.to)),
    after: stripInline(places.text.slice(span.to)),
  };
}
