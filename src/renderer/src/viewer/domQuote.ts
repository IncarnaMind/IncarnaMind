/**
 * Finding a quote in DOM a library drew (docx-preview's pages), and marking
 * it there, the way the text view marks it in its own text: the matched text
 * is wrapped in `<mark class="quote-highlight">`. The quote is found with the
 * Citation check's own matcher (`findQuoteInPieces`) over the DOM's text
 * nodes, a line break between blocks, so the badge and the highlight agree.
 */
import { findQuoteInPieces, type TextPiece, type TextRange } from "../../../shared/quoteMatch";
import { preparePieces } from "../../../shared/quotePieces";

const BLOCKS = new Set([
  "P",
  "DIV",
  "LI",
  "TD",
  "TH",
  "TR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "SECTION",
  "ARTICLE",
  "TABLE",
  "UL",
  "OL",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "FIGURE",
  "BLOCKQUOTE",
]);
const SKIPPED = new Set(["STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE"]);

/**
 * The text nodes under `root`, in order; only those `within` touches, if
 * given. Text under an element marked `data-quote-skip` inside `root` is
 * left out; `root` may itself be inside one, as a Word comment's note in the
 * margin is, to look in it alone.
 */
export function textNodes(root: Node, within?: Range): Text[] {
  const walker = root.ownerDocument?.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      const skipped = parent?.closest("[data-quote-skip]");
      if (
        !parent ||
        SKIPPED.has(parent.tagName) ||
        (skipped && skipped !== root && root.contains(skipped))
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!node.textContent) return NodeFilter.FILTER_REJECT;
      if (within && !within.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  for (let node = walker?.nextNode(); node; node = walker?.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** The nearest block element around a node: text in different blocks reads with a line break between. */
function blockOf(node: Node): Element | null {
  let current = node.parentElement;
  while (current && !BLOCKS.has(current.tagName)) current = current.parentElement;
  return current;
}

/**
 * The text nodes a Citation's quote is looked for in: the section it cites,
 * within the drawn article or notes of the Units it names, or the whole
 * Document when the section can't be placed though those Units are in the
 * file (#2810). `place` is empty when none of them is: there is nothing to
 * look in, and a match elsewhere would pass for the cited place.
 */
export function quoteNodesIn(
  body: Element,
  section: { range: Range } | null,
  place: string,
): Text[] {
  if (place === "") return [];
  if (section === null) return textNodes(body);
  return textNodes(body, section.range).filter((node) =>
    Boolean(node.parentElement?.closest(place)),
  );
}

/** The text nodes as the pieces of one text, a line break between blocks. */
export const piecesOf = (nodes: readonly Text[]): TextPiece[] =>
  nodes.map((node, index) => ({
    text: node.data,
    breakAfter: index + 1 < nodes.length && blockOf(node) !== blockOf(nodes[index + 1] as Node),
  }));

/**
 * Finds `quote` in `nodes` and wraps what it covers in marks; returns them in
 * order, or null if the quote isn't there. `style` gives the mark's class and
 * the data it carries: a Citation's wash, or a highlight's colour (#327).
 */
export interface MarkStyle {
  className: string;
  data: Record<string, string>;
  /** Joins a quote's parts that a line break split, so the wash reads as one. */
  joins?: boolean;
}

export function markText(
  nodes: readonly Text[],
  quote: string,
  style: MarkStyle,
  chosen?: TextRange,
): HTMLElement[] | null {
  const pieces = piecesOf(nodes);
  let found: { piece: number; start: number; end: number }[];
  if (chosen) {
    // The pieces of the occurrence the selection was made at, not another of the same words.
    found = [];
    let at = 0;
    for (const [index, piece] of pieces.entries()) {
      const start = Math.max(chosen.start, at) - at;
      const end = Math.min(chosen.end, at + piece.text.length) - at;
      if (start < end) found.push({ piece: index, start, end });
      at += piece.text.length + (piece.breakAfter ? 1 : 0);
    }
  } else {
    found = findQuoteInPieces(pieces, quote) ?? [];
  }
  if (found.length === 0) return null;
  const marks: HTMLElement[] = [];
  // From the last part back, so earlier offsets in the same text node still hold.
  for (let index = found.length - 1; index >= 0; index--) {
    const part = found[index] as (typeof found)[number];
    const node = nodes[part.piece] as Text;
    const range = node.ownerDocument.createRange();
    range.setStart(node, part.start);
    range.setEnd(node, part.end);
    const mark = node.ownerDocument.createElement("mark");
    const previous = found[index - 1];
    const next = found[index + 1];
    const joins =
      style.joins === true
        ? `${previous && part.start === 0 && previous.end === (nodes[previous.piece] as Text).data.length ? " quote-highlight--joins-before" : ""}${
            next && next.start === 0 && part.end === node.data.length
              ? " quote-highlight--joins-after"
              : ""
          }`
        : "";
    mark.className = `${style.className}${joins}`;
    for (const [name, value] of Object.entries(style.data)) mark.dataset[name] = value;
    try {
      range.surroundContents(mark);
    } catch {
      // A range that only partly covers another mark: this piece stays unmarked.
      continue;
    }
    marks.unshift(mark);
  }
  return marks;
}

/**
 * Finds and wraps many quotes in `nodes` in one pass: prepares `piecesOf(nodes)` once so the
 * document text is normalised once, skips parts that overlap an earlier quote's mark, and wraps
 * the DOM in reverse offset order so earlier offsets in every text node still hold.
 */
export function markTexts(
  nodes: readonly Text[],
  items: readonly { quote: string; style: MarkStyle }[],
): (HTMLElement[] | null)[] {
  if (nodes.length === 0 || items.length === 0) return items.map(() => null);
  const prepared = preparePieces(piecesOf(nodes));
  const results: (HTMLElement[] | null)[] = items.map(() => null);
  const takenByPiece = new Map<number, { start: number; end: number }[]>();
  const wraps: {
    item: number;
    partIndex: number;
    piece: number;
    start: number;
    end: number;
    style: MarkStyle;
  }[] = [];

  const hasUnclaimed = (ranges: readonly { piece: number; start: number; end: number }[]) =>
    ranges.some(
      (part) =>
        !(takenByPiece.get(part.piece) ?? []).some(
          (span) => part.start < span.end && span.start < part.end,
        ),
    );

  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex];
    if (!item) continue;
    const found = prepared.find(item.quote, hasUnclaimed);
    if (!found || found.length === 0) continue;
    let added = false;
    for (let partIndex = 0; partIndex < found.length; partIndex++) {
      const part = found[partIndex];
      if (!part) continue;
      const taken = takenByPiece.get(part.piece) ?? [];
      if (taken.some((span) => part.start < span.end && span.start < part.end)) continue;
      taken.push({ start: part.start, end: part.end });
      takenByPiece.set(part.piece, taken);
      wraps.push({
        item: itemIndex,
        partIndex,
        piece: part.piece,
        start: part.start,
        end: part.end,
        style: item.style,
      });
      added = true;
    }
    if (added) results[itemIndex] = [];
  }

  wraps.sort((a, b) => b.piece - a.piece || b.start - a.start);
  const orderedMarks = new Map<number, { partIndex: number; mark: HTMLElement }[]>();
  for (const wrap of wraps) {
    const node = nodes[wrap.piece];
    const parent = node?.parentNode;
    if (!node || !parent) continue;
    const text = node.data;
    if (wrap.start < 0 || wrap.end > text.length || wrap.start >= wrap.end) continue;
    const mark = node.ownerDocument.createElement("mark");
    mark.className = wrap.style.className;
    for (const [name, value] of Object.entries(wrap.style.data)) mark.dataset[name] = value;
    mark.textContent = text.slice(wrap.start, wrap.end);
    const after =
      wrap.end < text.length ? node.ownerDocument.createTextNode(text.slice(wrap.end)) : null;
    node.data = text.slice(0, wrap.start);
    const next = node.nextSibling;
    parent.insertBefore(mark, next);
    if (after) parent.insertBefore(after, next);
    const list = orderedMarks.get(wrap.item) ?? [];
    list.push({ partIndex: wrap.partIndex, mark });
    orderedMarks.set(wrap.item, list);
  }
  for (const [itemIndex, list] of orderedMarks) {
    list.sort((a, b) => a.partIndex - b.partIndex);
    results[itemIndex] = list.map((entry) => entry.mark);
  }
  return results;
}

/**
 * Finds `quote` in `nodes` and wraps what it covers in marks; returns them in
 * order, or null if the quote isn't there.
 */
export function markQuote(
  nodes: readonly Text[],
  quote: string,
  chosen?: TextRange,
): HTMLElement[] | null {
  return markText(
    nodes,
    quote,
    {
      className: "quote-highlight",
      data: { quoteHighlight: "" },
      joins: true,
    },
    chosen,
  );
}

/** Takes the marks `markQuote` made out again, leaving the text as it was. */
export function unmarkQuote(root: Element): void {
  for (const mark of root.querySelectorAll("mark[data-quote-highlight]")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
}

// A footnote's number, set as a superscript in the text, isn't in the text a quote is checked against.
export function withoutFootnoteNumbers<T>(body: HTMLElement, read: () => T): T {
  const numbers = [...body.querySelectorAll<HTMLElement>("sup")].filter((sup) =>
    /^\s*\d{1,3}\s*$/.test(sup.textContent ?? ""),
  );
  for (const sup of numbers) sup.dataset.quoteSkip = "";
  try {
    return read();
  } finally {
    for (const sup of numbers) delete sup.dataset.quoteSkip;
  }
}
