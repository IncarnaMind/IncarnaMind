import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  type CitationAttributes,
  PROPOSAL_DELETE_MARK,
} from "../../../core/api";
import { sentencesAt } from "../../../shared/sentenceCuts";
import { comparableSentence, INLINE_NODE, sentenceSpans, wordsAt } from "../../../shared/sentences";
import { citationSignOffBasis } from "../../../shared/signOffs";
import { wrapsAsSpaces } from "../../../shared/wrappedLines";
import { claimPlaces } from "./claimPlaces";
import { resolveDocPos } from "./docPos";
import { paragraphPlaces, readPlaces } from "./paragraphPlaces";
import { visibleTextBetween } from "./proposalRewrites";

export interface CitationSentenceSpan {
  blockId: string;
  before: string;
  sentence: string;
  after: string;
}

const stripInline = (text: string) => text.replaceAll(INLINE_NODE, "");

export function sentenceWordsForUpdate(
  doc: ProseMirrorNode,
  range: { from: number; to: number },
  state?: EditorState,
): string {
  if (state) {
    let hasRemoved = false;
    doc.nodesBetween(range.from, range.to, (node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === PROPOSAL_DELETE_MARK)) {
        hasRemoved = true;
        return false;
      }
      return !hasRemoved;
    });
    if (hasRemoved) {
      return comparableSentence(visibleTextBetween(state, range.from, range.to, " ", "")).replace(
        /\s+([.,;:!?。，；：！？])/gu,
        "$1",
      );
    }
  }
  const place = resolveTextblockPos(doc, range.from);
  if (!place) return "";
  const sentences = claimPlaces(place.parent, place.before(), {
    documentChipWords: true,
  }).sentences.filter((sentence) => sentence.from < range.to && sentence.to > range.from);
  return comparableSentence(
    sentences.map((sentence) => sentence.said ?? sentence.text).join(" "),
  ).replace(/\s+([.,;:!?。，；：！？])/gu, "$1");
}

/**
 * Finds the sentence span for Update the sentence (#4292):
 * - On the Citation's own hard-break line, takes the sentence containing it, or — when the
 *   Citation leads its paragraph or hard-break line ahead of text — the sentence following it.
 * - When a Citation stands alone on its hard-break line with no words on that line, falls back to
 *   the whole-Block sentence span (the sentence on the line above, matching `sentenceAround`).
 */
function updateSpanForCitation(
  text: string,
  at: number,
  figures: readonly number[],
): { from: number; to: number; sentenceFrom: number } | null {
  const lines = wrapsAsSpaces(text);
  const lineStart = lines.lastIndexOf("\n", at - 1) + 1;
  const nextBreak = lines.indexOf("\n", at);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const lineText = lines.slice(lineStart, lineEnd);
  const localAt = at - lineStart;
  const lineFigures = figures
    .filter((place) => place >= lineStart && place < lineEnd)
    .map((place) => place - lineStart);
  const spans = sentenceSpans(lineText, lineFigures);
  const containing = spans.find((each) => each.from <= localAt && localAt < each.to);
  if (containing) {
    return {
      from: lineStart + containing.from,
      to: lineStart + containing.to,
      sentenceFrom: lineStart + containing.from,
    };
  }
  const following = spans.find((each) => each.from > localAt);
  if (following) {
    const leadingOnly = stripInline(lineText.slice(0, following.from)).trim() === "";
    return {
      from: lineStart + Math.min(localAt, following.from),
      to: lineStart + following.to,
      sentenceFrom: leadingOnly ? lineStart : lineStart + Math.min(localAt, following.from),
    };
  }
  const whole = sentenceSpans(text, figures).find((each) => each.from <= at && at < each.to);
  return whole ? { from: whole.from, to: whole.to, sentenceFrom: whole.from } : null;
}

function resolveTextblockPos(doc: ProseMirrorNode, pos: number) {
  const $pos = resolveDocPos(doc, pos);
  return !$pos?.parent.isTextblock || $pos.depth === 0 ? null : $pos;
}

/**
 * The sentence an inline node at `pos` is in, as checks read sentences, with its text as they read
 * it, then as they read it before #5013 too (`readings`); null outside a paragraph's text.
 */
export function sentenceAround(
  doc: ProseMirrorNode,
  pos: number,
): { from: number; to: number; text: string; readings: string[] } | null {
  const $pos = resolveTextblockPos(doc, pos);
  if (!$pos) return null;
  const places = readPlaces($pos.parent, $pos.before());
  const at = places.inline.find((each) => each.pos === pos)?.at;
  if (at === undefined) return null;
  const figures = places.inline.flatMap(({ node, at: place }) =>
    node.type.name === CALCULATED_FIGURE_NODE ? [place] : [],
  );
  const span = sentenceSpans(places.text, figures).find((each) => each.from <= at && at < each.to);
  const from = span && places.starts[span.from];
  const to = span && places.ends[span.to - 1];
  return span === undefined || from === undefined || to === undefined
    ? null
    : {
        from,
        to,
        text: wordsAt(places.text, span),
        readings: sentencesAt(places.text, at, figures),
      };
}

/** What a mark on the Citation at `pos` rests on now, then what one made before #5013 did. */
export function citationBasesAt(
  doc: ProseMirrorNode,
  pos: number,
  attributes: CitationAttributes,
): [string, ...string[]] {
  const [now = "", ...earlier] = sentenceAround(doc, pos)?.readings ?? [];
  const basis = (sentence: string) => citationSignOffBasis(sentence, attributes);
  return [basis(now), ...earlier.map(basis)];
}

/** Update-the-sentence span around `pos`, including leading Citations on a line (#4292). */
export function sentenceForUpdate(
  doc: ProseMirrorNode,
  pos: number,
): { from: number; to: number; text: string } | null {
  const $pos = resolveTextblockPos(doc, pos);
  if (!$pos) return null;
  const places = paragraphPlaces($pos.parent, $pos.before());
  const at = places.inline.find((each) => each.pos === pos)?.at;
  if (at === undefined) return null;
  const figures = places.inline.flatMap(({ node, at: place }) =>
    node.type.name === CALCULATED_FIGURE_NODE ? [place] : [],
  );
  const span = updateSpanForCitation(places.text, at, figures);
  if (!span) return null;
  const from = places.starts[span.from];
  const to = places.ends[span.to - 1];
  return from === undefined || to === undefined
    ? null
    : { from, to, text: wordsAt(places.text, span) };
}

/**
 * Whether the Citation at `pos` is in a paragraph's text that holds no sentence around it (#4637);
 * false where there is no paragraph to read, as in a footnote's own editor.
 */
export function standsAloneInParagraph(doc: ProseMirrorNode, pos: number): boolean {
  const $pos = resolveTextblockPos(doc, pos);
  if (!$pos) return false;
  const places = paragraphPlaces($pos.parent, $pos.before());
  const at = places.inline.find((each) => each.pos === pos)?.at;
  if (at === undefined) return false;
  const figures = places.inline.flatMap(({ node, at: place }) =>
    node.type.name === CALCULATED_FIGURE_NODE ? [place] : [],
  );
  return updateSpanForCitation(places.text, at, figures) === null;
}

/**
 * The cited Block id and exact prose before, inside, and after the sentence around `pos` (#4285),
 * matching the Block prose `updateCitationGuard` reads from Yjs.
 */
export function citationSentenceSpan(
  doc: ProseMirrorNode,
  pos: number,
): CitationSentenceSpan | null {
  const $pos = resolveTextblockPos(doc, pos);
  if (!$pos) return null;
  const rawId: unknown = $pos.parent.attrs[BLOCK_ID_ATTRIBUTE];
  if (typeof rawId !== "string" || rawId === "") return null;
  const places = paragraphPlaces($pos.parent, $pos.before());
  const at = places.inline.find((each) => each.pos === pos)?.at;
  if (at === undefined) return null;
  const figures = places.inline.flatMap(({ node, at: place }) =>
    node.type.name === CALCULATED_FIGURE_NODE ? [place] : [],
  );
  const span = updateSpanForCitation(places.text, at, figures);
  if (!span) return null;
  return {
    blockId: rawId,
    before: stripInline(places.text.slice(0, span.sentenceFrom)),
    sentence: stripInline(places.text.slice(span.sentenceFrom, span.to)),
    after: stripInline(places.text.slice(span.to)),
  };
}
