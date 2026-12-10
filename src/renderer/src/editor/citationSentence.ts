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
  const span = sentenceSpans(places.text, figures).find((each) => each.from <= at && at < each.to);
  const from = span && places.starts[span.from];
  const to = span && places.ends[span.to - 1];
  return span === undefined || from === undefined || to === undefined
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
  const span = sentenceSpans(places.text, figures).find((each) => each.from <= at && at < each.to);
  if (!span) return null;
  const strip = (text: string) => text.replaceAll(INLINE_NODE, "");
  return {
    blockId: rawId,
    before: strip(places.text.slice(0, span.from)),
    sentence: strip(places.text.slice(span.from, span.to)),
    after: strip(places.text.slice(span.to)),
  };
}
