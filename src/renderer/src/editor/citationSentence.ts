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

/**
 * Finds the sentence span on the same hard-break line as `at`. A Citation that leads its Block or
 * hard-break line attaches to the sentence following it on that line rather than returning null or
 * pulling in the previous line (#4292).
 */
function spanForCitation(
  text: string,
  at: number,
  figures: readonly number[],
): { from: number; to: number; sentenceFrom: number } | null {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const nextBreak = text.indexOf("\n", at);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const lineText = text.slice(lineStart, lineEnd);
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
  if (!following) return null;
  const leadingOnly = stripInline(lineText.slice(0, following.from)).trim() === "";
  return {
    from: lineStart + Math.min(localAt, following.from),
    to: lineStart + following.to,
    sentenceFrom: leadingOnly ? lineStart : lineStart + Math.min(localAt, following.from),
  };
}

/**
 * The sentence an inline node at `pos` is in, as checks read sentences, with its text as they read
 * it; null outside a paragraph's text.
 */
export function sentenceAround(
  doc: ProseMirrorNode,
  pos: number,
): { from: number; to: number; text: string } | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.depth === 0) return null;
  const places = paragraphPlaces($pos.parent, $pos.before());
  const at = places.inline.find((each) => each.pos === pos)?.at;
  if (at === undefined) return null;
  const figures = places.inline.flatMap(({ node, at: place }) =>
    node.type.name === CALCULATED_FIGURE_NODE ? [place] : [],
  );
  const span = spanForCitation(places.text, at, figures);
  if (!span) return null;
  const from = places.starts[span.from];
  const to = places.ends[span.to - 1];
  return from === undefined || to === undefined
    ? null
    : { from, to, text: places.text.slice(span.from, span.to) };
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
  const span = spanForCitation(places.text, at, figures);
  if (!span) return null;
  return {
    blockId: rawId,
    before: stripInline(places.text.slice(0, span.sentenceFrom)),
    sentence: stripInline(places.text.slice(span.sentenceFrom, span.to)),
    after: stripInline(places.text.slice(span.to)),
  };
}
