import type { FoldedText } from "../../../shared/findFold";
import { BLOCK_BREAK, findNeedle, foldWithPositions, spansOf } from "./findText";

/** Words that are the viewer's own, not the Document's: a slide's number, a button, a hidden copy. */
const NOT_THE_DOCUMENT =
  "[data-quote-skip], [aria-hidden='true'], [hidden], script, style, noscript, template, button";
/** Words the Document has in a picture, laid over it unseen for Find alone (`PictureWords`). */
const IN_A_PICTURE = "[data-picture-words]";
/** Elements that start a block of their own: a match never runs from one into the next. */
const BLOCK =
  "p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, figcaption, dt, dd, div, section, article";

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** Cached folded text per DOM Text node, re-checked against `text.data` so mutations never go stale. */
const foldedDomText = new WeakMap<Text, { raw: string; folded: FoldedText }>();

function foldedOfDomText(text: Text): FoldedText {
  const raw = text.data;
  const cached = foldedDomText.get(text);
  if (cached && cached.raw === raw) return cached.folded;
  const folded = foldWithPositions(raw);
  foldedDomText.set(text, { raw, folded });
  return folded;
}

/** The words a viewer draws, folded for Find, with exact original DOM positions for every unit. */
export interface DrawnText {
  folded: string;
  nodes: Text[];
  /** For each UTF-16 unit of `folded`, index into `nodes` (-1 for synthetic separators). */
  nodeIndex: number[];
  /** Inclusive UTF-16 start offset inside its Text node. */
  from: number[];
  /** Exclusive UTF-16 end offset inside its Text node. */
  to: number[];
}

/**
 * Reads the Document's words drawn under `root`: a `BLOCK_BREAK` between two blocks, a line break
 * between two lines of one block.
 */
export function drawnText(root: Element): DrawnText {
  const parts: string[] = [];
  const drawn: DrawnText = { folded: "", nodes: [], nodeIndex: [], from: [], to: [] };
  let lastBlock: Element | null = null;
  let lineBreak = false;
  const pushSeparator = (char: string) => {
    parts.push(char);
    drawn.nodeIndex.push(-1);
    drawn.from.push(0);
    drawn.to.push(0);
  };
  const read = (parent: Node, block: Element) => {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === TEXT_NODE) {
        const text = node as Text;
        if (text.data === "") continue;
        if (drawn.nodes.length > 0 && block !== lastBlock) pushSeparator(BLOCK_BREAK);
        else if (drawn.nodes.length > 0 && lineBreak) pushSeparator("\n");
        lastBlock = block;
        lineBreak = false;
        const idx = drawn.nodes.length;
        drawn.nodes.push(text);
        const folded = foldedOfDomText(text);
        parts.push(folded.text);
        const len = folded.text.length;
        if (folded.from === null || folded.to === null) {
          for (let i = 0; i < len; i++) {
            drawn.nodeIndex.push(idx);
            drawn.from.push(i);
            drawn.to.push(i + 1);
          }
        } else {
          for (let i = 0; i < len; i++) {
            drawn.nodeIndex.push(idx);
            drawn.from.push(folded.from[i] ?? 0);
            drawn.to.push(folded.to[i] ?? 0);
          }
        }
      } else if (node.nodeType === ELEMENT_NODE) {
        const element = node as Element;
        if (element.tagName === "BR") lineBreak = true;
        else if (!element.matches(NOT_THE_DOCUMENT) || element.matches(IN_A_PICTURE)) {
          read(element, element.matches(BLOCK) ? element : block);
        }
      }
    }
  };
  read(root, root);
  drawn.folded = parts.join("");
  return drawn;
}

/** One place a query is in the words drawn: its first character and its last, by node. */
export interface DrawnPlace {
  from: { node: Text; offset: number };
  to: { node: Text; offset: number };
}

/** Each place `query` is in the words drawn, ignoring case, width, accents and script variants. */
export function placesOf(drawn: DrawnText, query: string): DrawnPlace[] {
  const places: DrawnPlace[] = [];
  let lastEndNode = -1;
  let lastEndExclusive = -1;
  for (const span of spansOf(drawn.folded, findNeedle(query))) {
    const startIdx = drawn.nodeIndex[span.start] ?? -1;
    const endIdx = drawn.nodeIndex[span.end - 1] ?? -1;
    const startNode = startIdx >= 0 ? drawn.nodes[startIdx] : undefined;
    const endNode = endIdx >= 0 ? drawn.nodes[endIdx] : undefined;
    const startOffset = drawn.from[span.start];
    const endExclusive = drawn.to[span.end - 1];
    if (
      startNode &&
      endNode &&
      startOffset !== undefined &&
      endExclusive !== undefined &&
      endExclusive > 0 &&
      (startIdx > lastEndNode || (startIdx === lastEndNode && startOffset >= lastEndExclusive))
    ) {
      places.push({
        from: { node: startNode, offset: startOffset },
        to: { node: endNode, offset: endExclusive - 1 },
      });
      lastEndNode = endIdx;
      lastEndExclusive = endExclusive;
    }
  }
  return places;
}

/** A range over each place `query` is in the words drawn. */
export function rangesOf(drawn: DrawnText, query: string): Range[] {
  return placesOf(drawn, query).map(({ from, to }) => {
    const range = from.node.ownerDocument.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset + 1);
    return range;
  });
}
