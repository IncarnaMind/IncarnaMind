import { BLOCK_BREAK, findNeedle, foldText, spansOf } from "./findText";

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

/** The words a viewer draws, folded for Find, with the text node each run of them is in. */
export interface DrawnText {
  folded: string;
  nodes: Text[];
  /** Where each node's words start in `folded`. */
  starts: number[];
}

/**
 * Reads the Document's words drawn under `root`: a `BLOCK_BREAK` between two blocks, a line break
 * between two lines of one block.
 */
export function drawnText(root: Element): DrawnText {
  const drawn: DrawnText = { folded: "", nodes: [], starts: [] };
  let lastBlock: Element | null = null;
  let lineBreak = false;
  const read = (parent: Node, block: Element) => {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === TEXT_NODE) {
        const text = node as Text;
        if (text.data === "") continue;
        if (drawn.nodes.length > 0 && block !== lastBlock) drawn.folded += BLOCK_BREAK;
        else if (drawn.nodes.length > 0 && lineBreak) drawn.folded += "\n";
        lastBlock = block;
        lineBreak = false;
        drawn.nodes.push(text);
        drawn.starts.push(drawn.folded.length);
        drawn.folded += foldText(text.data);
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
  return drawn;
}

/** One place a query is in the words drawn: its first character and its last, by node. */
export interface DrawnPlace {
  from: { node: Text; offset: number };
  to: { node: Text; offset: number };
}

/** Each place `query` is in the words drawn, ignoring case and width. */
export function placesOf(drawn: DrawnText, query: string): DrawnPlace[] {
  const places: DrawnPlace[] = [];
  for (const span of spansOf(drawn.folded, findNeedle(query))) {
    const from = placeOf(drawn, span.start);
    const to = placeOf(drawn, span.end - 1);
    if (from && to) places.push({ from, to });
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

/** The node holding the character at `at` in `folded`, and the character's offset in it. */
function placeOf(drawn: DrawnText, at: number): { node: Text; offset: number } | null {
  let low = 0;
  let high = drawn.starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((drawn.starts[middle] ?? 0) <= at) low = middle;
    else high = middle - 1;
  }
  const node = drawn.nodes[low];
  const start = drawn.starts[low];
  if (!node || start === undefined || at - start >= node.data.length) return null;
  return { node, offset: at - start };
}
