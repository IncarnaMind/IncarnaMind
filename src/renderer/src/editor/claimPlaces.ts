import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { resultsInText } from "../../../shared/claimSentences";
import {
  type InlineTextPiece,
  inlineRange,
  nodePiece,
  projectInlineText,
} from "../../../shared/inlineText";
import { sentenceSpansWith } from "../../../shared/sentenceCuts";
import { wordsAt } from "../../../shared/sentences";
import { readPlaces } from "./paragraphPlaces";
import { resultsOn } from "./placedResults";
import { raisedReader } from "./saidWords";

function computeClaimPlaces(
  block: ProseMirrorNode,
  pos: number,
  options: { documentChipWords?: boolean } = {},
) {
  const raw = readPlaces(block, pos);
  const read = raisedReader(block, pos);
  const pieces: InlineTextPiece[] = [];
  let at = 0;
  const addText = (to: number) => {
    for (let next = at; at < to; at = next) {
      do next++;
      while (next < to && raw.starts[next] === raw.ends[next - 1]);
      const [from, end] = [raw.starts[at], raw.ends[next - 1]];
      if (from === undefined || end === undefined) continue;
      const text = raw.text.slice(at, next);
      pieces.push({ kind: "text", text, ...(read && { said: read(text, from) }), from, to: end });
    }
  };
  for (const each of raw.inline) {
    addText(each.at);
    const place = { from: each.pos, to: raw.ends[each.at] ?? each.pos + each.node.nodeSize };
    pieces.push(nodePiece(each.node.type.name, each.node.attrs, place, options));
    at = each.at + 1;
  }
  addText(raw.text.length);
  const projection = projectInlineText(pieces);
  const citations = pieces.filter((piece) => piece.kind === "citation");
  const results = resultsInText(projection, resultsOn(block, pos));
  const sentences = sentenceSpansWith(projection.text, results).flatMap((span, index, all) => {
    const range = inlineRange(projection, span.from, span.to);
    if (!range) return [];
    const { from, to: end } = range;
    const next = projection.starts[all[index + 1]?.from ?? projection.text.length] ?? Infinity;
    const to = citations
      .filter((cite) => cite.from >= end && cite.to <= next)
      .reduce((last, cite) => Math.max(last, cite.to), end);
    const text = wordsAt(projection.text, span);
    const said = read && { said: wordsAt(projection.said, span) };
    return [{ start: span.from, end: span.to, from, to, text, ...said }];
  });
  const inline = raw.inline.map((each) => {
    const at = projection.rawStarts.findIndex((start) => start !== null && start >= each.at);
    return { ...each, at: at < 0 ? projection.text.length : at };
  });
  return { ...projection, inline, sentences };
}

/**
 * Per-block zero-based sentence places shared between `ClaimChecks` and `noteHealth` (#3943).
 */
const zeroPlacesCache = new WeakMap<ProseMirrorNode, ReturnType<typeof computeClaimPlaces>>();

export function claimPlaces(
  block: ProseMirrorNode,
  pos: number,
  options: { documentChipWords?: boolean } = {},
) {
  if (pos === 0 && !options.documentChipWords) {
    const cached = zeroPlacesCache.get(block);
    if (cached) return cached;
    const computed = computeClaimPlaces(block, 0);
    zeroPlacesCache.set(block, computed);
    return computed;
  }
  return computeClaimPlaces(block, pos, options);
}
