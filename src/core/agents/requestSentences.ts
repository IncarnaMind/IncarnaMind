import * as Y from "yjs";
import { claimSentenceFrame } from "../../shared/claimSentences";
import { inlinePieces } from "../answers/checks/inlinePieces";
import { CITATION_NODE, type CitationAttributes } from "../api";
import { textBlocks } from "../proposals/write";

/** Sentences a request may name, including headings and sentences with a waiting change. */
export function requestSentences(blocks: Y.XmlFragment) {
  return textBlocks(blocks, { notes: true }).flatMap(({ element }) => {
    let at = 0;
    const citations = element.toArray().flatMap((node) => {
      if (node instanceof Y.XmlText) {
        at += node.length;
        return [];
      }
      if (!(node instanceof Y.XmlElement)) return [];
      const from = at++;
      return node.nodeName === CITATION_NODE
        ? [{ from, attributes: node.getAttributes() as Partial<CitationAttributes> }]
        : [];
    });
    return [false, true].flatMap((documentChipWords) =>
      claimSentenceFrame(inlinePieces(element, { documentChipWords })).spans.map((span) => ({
        element,
        from: span.from,
        to: span.to,
        text: span.projection.said,
        documentChipWords,
        citations: citations
          .filter((each) => each.from >= span.from && each.from < span.extent)
          .map((each) => each.attributes),
      })),
    );
  });
}
